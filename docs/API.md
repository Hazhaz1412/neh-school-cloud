# API — NEH School Online

Base URL: `https://<cloudfront-domain>/api` (CloudFront chuyển `/api/*` về HTTP API `$default` stage).
Xác thực: header `Authorization: Bearer <Cognito access token>` (access token lấy từ `InitiateAuth` với
`AuthFlow=USER_PASSWORD_AUTH`, app client public không secret).

Mọi phản hồi là JSON. Lỗi có dạng `{"error":"CODE","message":"..."}`. Giới hạn: 25 req/s, burst 50.
CloudFront chuyển nguyên mã 401/403/404 của API (đã bỏ trang lỗi SPA để JSON lỗi không bị đổi thành HTML 200).

## Công khai

| Phương thức | Đường dẫn | Mô tả |
| --- | --- | --- |
| GET | `/health` | `{ok, service, version, region, time, services[]}` |
| GET | `/shop` | Danh mục tiệm (`items[]`: id, name, desc, kind, slot, basePrice, discountPct, price, stock (-1 = vô hạn), featured, rotation). `kind:"skin"` là trang phục (6 món, 120–240$) |
| GET | `/news?limit=20` | Bảng tin thành phố (mới nhất trước) |
| GET | `/leaderboard?board=night1:speed&limit=20` | Top người chơi; kèm `boards` (nhãn + đơn vị). Board: `night1:speed`, `night0:speed`, `chess:wins`, `caro:wins` |
| GET | `/chat?limit=30&room=CODE` | Lịch sử chat sân trường (`room` trống) hoặc chat phòng |
| GET | `/presence` | `{online}` — số kết nối WebSocket đang mở |
| GET | `/server` | `{ok, state, host, port, instanceId}` — state: `running|booting|stopping|stopped` (`stopped` khi chưa có máy/chưa bật); `host` là public IP hiện tại của máy chủ game Godot (UDP ENet), rỗng nếu chưa có máy |
| POST | `/telemetry` | `{event, data?, clientTime?}` → SQS (202). `event` khớp `^[a-z][a-z0-9_.-]{2,39}$` |

## Cần đăng nhập (JWT)

| Phương thức | Đường dẫn | Mô tả |
| --- | --- | --- |
| GET | `/me` | Hồ sơ + ví + túi đồ (gồm skin đã mua) + `player.equippedSkin` + điểm. Lần đầu tự tạo player (ví 300$). |
| POST | `/me/equip` | `{itemId}` — mặc một skin đã mua (hoặc `skin-mac-dinh` miễn phí). Chưa sở hữu → 403 `NOT_OWNED`; không phải skin → 404 `NOT_A_SKIN`. Trả `{ok, equippedSkin}`. |
| POST | `/me/profile` | `{name}` (2–24 ký tự) → đổi tên hiển thị trong sảnh và trên đầu nhân vật. Lỗi 400 `BAD_NAME`. Trả `{ok, name}`. |
| POST | `/server/wake` | Tạo máy EC2 từ launch template nếu chưa có (hoặc start nếu đang stopped) → 202 `{ok, state:"booting", host, port}`; đang chạy → 200. Nhiều request đồng thời chỉ tạo 1 máy (khoá DynamoDB `neh-locks`). |
| GET | `/me/save` | Bản lưu mây `{version, save, chapter, updatedAt}` |
| POST | `/me/save` | `{save, chapter?, version?}` → ghi bản lưu mới, `version` tăng 1. Nếu gửi `version` cũ → 409 `VERSION_CONFLICT` |
| POST | `/me/score` | `{board, score, meta?}` → chỉ lưu nếu tốt hơn kỷ lục cũ: `{improved, best, rank}` |
| POST | `/shop/buy` | `{itemId, qty=1}` → 202 `{orderId, status:"PENDING", total, executionArn}`; poll `/orders/{orderId}` |
| GET | `/orders` | 20 đơn gần nhất của mình |
| GET | `/orders/{orderId}` | `{status: PENDING|COMPLETED|FAILED, failReason, itemName, qty, total, ...}` |
| POST | `/rooms` | `{title?, maxPlayers? (2..8, mặc định 4)}` → 201 `{room}`; tạo mã 4 ký tự |
| GET | `/rooms` | Danh sách phòng đang mở còn chỗ |
| GET | `/rooms/{code}` | Chi tiết phòng (thành viên, trạng thái) |
| POST | `/rooms/{code}/join` | Vào phòng (409 `ROOM_FULL` / `ROOM_CLOSED`) |
| POST | `/rooms/{code}/leave` | Rời phòng (chủ rời → phòng đóng) |
| POST | `/rooms/{code}/ready` | `{ready: bool}` |
| POST | `/rooms/{code}/start` | Chỉ chủ phòng: `OPEN → PLAYING` |

### Hình dạng `room`

```json
{
  "code": "K7QM", "title": "Phòng của peter", "hostName": "peter",
  "status": "OPEN", "maxPlayers": 4, "players": 2,
  "isHost": false, "joined": true,
  "members": [{ "name": "peter", "ready": true, "host": true }],
  "createdAt": "...", "updatedAt": "..."
}
```

## Quản trị (`x-admin-key`)

Header `x-admin-key: <adminKey>` (đọc từ Secrets Manager `neh-school/admin`). Không cần Cognito.

| Phương thức | Đường dẫn | Body |
| --- | --- | --- |
| POST | `/admin/restock` | `{itemId, stock}` (stock ≥ -1) |
| POST | `/admin/news` | `{title, body, kind?}` → lưu `news` + phát `NewsPublished` |
| POST | `/admin/grant` | `{playerId, itemId, qty}` |
| POST | `/admin/discount` | `{itemId, discountPct (0..90)}` → phát `ShopRotated` |

## WebSocket

`wss://<api-id>.execute-api.ap-southeast-1.amazonaws.com/prod?token=<access token>`
Token thiếu/sai → bị từ chối (403) ở `$connect` (REQUEST authorizer kiểm tra JWT Cognito).

Gửi lên (`action`):

| action | Gửi | Kết quả |
| --- | --- | --- |
| `chat` | `{action:"chat", text}` | Lưu `chat` (sân trường) + phát cho mọi kết nối: `{type:"chat", room:"san-xuong", id, name, text, ts}` |
| `room_chat` | `{action:"room_chat", room:"K7QM", text}` | Chỉ thành viên phòng; lưu `chat` (`room#K7QM`) + phát cho thành viên: `{type:"chat", room:"room#K7QM", ...}` |
| `ping` | `{action:"ping"}` | `{type:"pong", t}` |
| `presence` | `{action:"presence"}` | `{type:"presence", online}` |

Nhận thêm (đẩy từ EventBridge): `{type:"order", orderId, itemName, qty, total, status:"COMPLETED"}`,
`{type:"shop_rotated", itemId, name, discountPct}`, `{type:"news", newsId, title}`,
`{type:"room", code, event: joined|left|ready|started|closed, name, ready, status, players}`,
`{type:"error", error, message}`.

## Cognito (gọi trực tiếp từ client, không qua API)

- Endpoint: `https://cognito-idp.ap-southeast-1.amazonaws.com/`, header `X-Amz-Target: AWSCognitoIdentityProviderService.<Op>`.
- `SignUp {ClientId, Username, Password}` → Pre Sign-Up trigger tự confirm (không cần bước email).
- `InitiateAuth {AuthFlow:"USER_PASSWORD_AUTH", ClientId, AuthParameters:{USERNAME, PASSWORD}}` → `AuthenticationResult` (AccessToken, IdToken, RefreshToken, ExpiresIn 3600).
- `InitiateAuth {AuthFlow:"REFRESH_TOKEN_AUTH", ClientId, AuthParameters:{REFRESH_TOKEN}}` → token mới.
- `GET /config.js` trên trang web trả về `region`, `userPoolId`, `clientId`, `wsUrl`, `version` (không có secret).

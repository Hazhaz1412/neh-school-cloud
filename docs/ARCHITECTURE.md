# Kiến trúc — NEH School Online

Toàn bộ hạ tầng viết bằng Terraform trong tài khoản AWS `227281812960`, region `ap-southeast-1`
(Singapore), gói FREE (credit ~199 USD, hạn 2027-04-14). Phần API/tiệm/tài khoản là serverless; **máy chủ
game Godot** là 1 EC2 `t3.small` (x86_64, AL2023) chạy `--headless --server` nghe ENet UDP 7777, có
Elastic IP `13.215.43.186`, quản trị bằng SSM (không mở SSH) và tự tắt sau 15 phút không có người chơi.

## Sơ đồ

```
                        Người chơi (game Godot / trình duyệt)
                                      │  HTTPS
                                      ▼
                        ┌───────────────────────────┐
                        │  CloudFront (PriceClass 200)│
                        │  WAF: managed rules + rate │  us-east-1 scope CLOUDFRONT
                        └───────┬──────────────┬─────┘
                     /*         │              │  /api/*
                                ▼              ▼
                   S3 (private, OAC)      API Gateway HTTP API ($default)
                   - index.html, app.js   - JWT authorizer (Cognito)
                   - config.js (TF)       - throttle 25 rps / burst 50
                   - snapshots/*.json     - access logs JSON
                                               │ AWS_PROXY
                                               ▼
                     ┌──────────────────── Lambda (Node 22, arm64) ────────────────────┐
                     │ api-health · api-shop · api-news · api-leaderboard · api-me      │
                     │ api-save · api-score · api-shop-buy · api-orders · api-chat     │
                     │ api-presence · api-telemetry · api-admin · api-rooms            │
                     └──────┬───────────────┬───────────────┬──────────────┬───────────┘
                            │               │               │              │
                  Cognito JWT      DynamoDB (10 bảng)   SQS telemetry   Step Functions
                  + PreSignUp      + Streams (Orders)   (+ DLQ)          neh-checkout
                  trigger          + TTL (chat, rooms)        │               │
                            │                                ▼               │
                            │                       telemetry-consumer       │  direct
                            │                       → Stats + CloudWatch    │  service
                            │                                              │  integration
                            │   ┌──────────── WebSocket API (prod) ◄───────┘
                            │   │  $connect (authorizer Lambda, JWT)
                            │   │  $disconnect · $default (chat/ping/presence/room_chat)
                            │   ▼
                            │  Connections table  ◄── events-fanout Lambda ◄── EventBridge bus
                            │                                              neh-school-events
                            │                                              (rule + archive 7d)
                            │  EventBridge Scheduler (giờ VN):
                            │   - 00:05 mỗi ngày: job-rotate-shop  → S3/ShopItems + EventBridge
                            │   - mỗi giờ:        job-snapshot      → S3 snapshots + CloudFront invalidation
                            │   - 03:30 Chủ nhật: job-cleanup       → xoá connection cũ, đơn treo
                            ▼
                  CloudWatch: 5 alarm → SNS neh-school-alerts; dashboard; log groups (retention 14 ngày)
                  AWS Budgets: ngân sách 10 USD/tháng → cùng SNS topic
                  X-Ray: tracing cho mọi Lambda + Step Functions
                  Secrets Manager: neh-school/admin (x-admin-key) · SSM Parameter Store: config + ws-endpoint
```

## Dịch vụ AWS dùng (25)

| Dịch vụ | Dùng để làm gì trong NEH School Online |
| --- | --- |
| Amazon Cognito | User pool `neh-school-players`, app client `neh-school-game-client` (USER_PASSWORD_AUTH), Pre Sign-Up Lambda tự xác nhận tài khoản, access token JWT 60 phút. |
| API Gateway — HTTP API | Toàn bộ `/api/*` dưới `$default` stage: 22 route, JWT authorizer cho `/api/me*`, `/api/orders*`, `/api/shop/buy`, `/api/rooms*`; throttle; access log JSON. |
| API Gateway — WebSocket API | Kênh chat + presence + sự kiện phòng. `$connect` có Lambda REQUEST authorizer xác thực token Cognito. |
| AWS Lambda | 25 hàm Node.js 22 arm64 (esbuild bundle, X-Ray Active): API, trigger Cognito, authorizer WS, WS handlers, stream/SQS consumer, 3 job định kỳ. |
| Amazon DynamoDB | 10 bảng on-demand: `players, saves, inventory, shop-items, orders, leaderboard, chat (TTL), connections, news, stats, rooms (TTL)` — thực tế 11 bảng, tất cả PAY_PER_REQUEST. |
| DynamoDB Streams | Stream `NEW_AND_OLD_IMAGES` trên `orders` → `orders-stream` đếm đơn hoàn tất/thất bại vào `stats` + custom metric. |
| AWS Step Functions | State machine `neh-checkout`: giữ kho → trừ tiền → cấp đồ → hoàn tất đơn → phát EventBridge; Catch hoàn tiền/trả kho (`RefundFunds`, `ReleaseStock`) trước khi `Fail`. Direct service integration (không Lambda trung gian). |
| Amazon EventBridge | Bus riêng `neh-school-events`: rule `neh-school-fanout` (OrderCompleted, ShopRotated, NewsPublished, RoomUpdated) → Lambda fan-out; archive 7 ngày. |
| EventBridge Scheduler | 3 lịch giờ `Asia/Ho_Chi_Minh`: xoay hàng tiệm 00:05, snapshot xếp hạng mỗi giờ, dọn dẹp 03:30 Chủ nhật. |
| Amazon EC2 | 1 máy `t3.small` cho máy chủ game Godot headless: sảnh chờ (tạo/tìm/vào bằng mã, sẵn sàng, chat) + mô phỏng Đêm 1 (bác bảo vệ + luật bắt/nhốt/cứu), gửi snapshot 10 Hz. Elastic IP cố định, SG chỉ mở UDP 7777, IAM role SSM + đọc S3 artifact, tự tắt khi vắng (`neh-idle.timer` → poweroff → stop). |
| Amazon EKS (Auto Mode) | Tầng microservices tuỳ chọn (`infra/eks/`, state riêng): cluster Auto Mode (Karpenter tự cấp/thu node, Pod Identity agent có sẵn, tự tạo NLB từ Service type LoadBalancer), addon metrics-server; 2 Deployment Node 22 + HPA CPU 45% (neh-catalog 2→6, neh-player 2→5); Pod Identity role đọc/ghi DynamoDB, không có key trong pod. |
| Amazon ECR | 2 repo `neh-school/eks-catalog`, `neh-school/eks-player` cho image microservice. |
| Elastic Load Balancing (NLB) | 2 NLB internet-facing do EKS Auto Mode tạo từ Service `LoadBalancer` của 2 microservice. |
| Amazon SQS | `neh-school-telemetry` (visibility 30s, retention 4 ngày) + DLQ `neh-school-telemetry-dlq` (maxReceiveCount 3); Lambda event source mapping. |
| Amazon SNS | Topic `neh-school-alerts`: đích của 5 CloudWatch alarm + AWS Budgets; có thể thêm email qua `alert_email`. |
| Amazon S3 | Bucket `neh-school-site-227281812960` (private, versioning, SSE-S3): web show-tech + `config.js` do Terraform render + `snapshots/leaderboard.json`. |
| Amazon CloudFront | Phân phối web + đưa `/api/*` về HTTP API cùng origin (không CORS trên trình duyệt); OAC; SecurityHeadersPolicy; lỗi 403/404 → `index.html`. |
| AWS WAF | Web ACL `neh-school-edge` (us-east-1, scope CLOUDFRONT): `AWSManagedRulesCommonRuleSet`, `AWSManagedRulesKnownBadInputsRuleSet`, rate-based 2000 req/5 phút. Tắt bằng `enable_waf=false`. |
| AWS X-Ray | Tracing bật trên mọi Lambda và Step Functions. |
| Amazon CloudWatch | Log group có retention cho Lambda/API/SFN; 5 alarm (API 5xx, lỗi shop-buy, lỗi orders-stream, DLQ có message, lỗi WS) → SNS; dashboard `neh-school-online`; custom metric `NEH/Shop` + `NEH/Game`. |
| AWS Secrets Manager | Secret `neh-school/admin` (random 40 ký tự) = `x-admin-key` cho `/api/admin/*`. |
| AWS Systems Manager | Parameter Store: `/neh-school/online/enabled`, `/neh-school/online/config`, `/neh-school/ws-endpoint` (endpoint WS đọc lúc cold start). |
| AWS Budgets | `neh-school-monthly` 10 USD/tháng, cảnh báo 50% forecast, 80% actual, 100% actual → SNS. |
| AWS IAM | 6 role Lambda (api, ws, triggers, jobs, authorizer, presignup) + role Step Functions + role Scheduler + role API Gateway logs; policy tối thiểu quyền. |
| Amazon Cognito (trigger) / Lambda Permission | Quyền để Cognito, API Gateway, EventBridge gọi Lambda. |
| AWS SES (tuỳ chọn, đang tắt) | `enable_ses=false` — bật khi có identity đã verify để gửi email hoá đơn. |

## Luồng mua hàng (Step Functions)

1. `POST /api/shop/buy {itemId, qty}` → `api-shop-buy` tạo đơn `PENDING` (DynamoDB `orders`) rồi `StartExecution` với input `{orderId, playerId, itemId, qty, total(=string), negQty, now, eventDetail}`.
2. `ReserveStock` — `dynamodb:updateItem` `shop-items`: `ADD stock :negQty` với điều kiện `attribute_not_exists(stock) OR stock < 0 OR stock >= :qty`. Thiếu hàng → `OutOfStock` → `MarkFailed(OUT_OF_STOCK)`.
3. `ReserveFunds` — `dynamodb:updateItem` `players`: `SET money = money - :total` với điều kiện `money >= :total`. Thiếu tiền → `InsufficientFunds` → `ReleaseStock` → `MarkFailed(INSUFFICIENT_FUNDS)`.
4. `GrantItem` — `inventory`: `ADD qty :qty`. Lỗi bất kỳ → `InternalError` → `RefundFunds` → `ReleaseStock` → `MarkFailed(INTERNAL_ERROR)`.
5. `CompleteOrder` — `orders`: `status = COMPLETED`. Lỗi → hoàn tiền/trả kho.
6. `PublishEvent` — `events:putEvents` detail-type `OrderCompleted`.
7. EventBridge rule → `events-fanout` → WebSocket báo cho đúng người chơi (`{type:"order", status:"COMPLETED"}`).
8. DynamoDB Streams → `orders-stream` cộng `stats` (`orders_completed` / `orders_failed`) + CloudWatch `OrdersCompleted/OrdersFailed`.

Khách chờ bằng cách poll `GET /api/orders/{orderId}` (trạng thái `PENDING → COMPLETED | FAILED` có `failReason`).

## Luồng phòng ("Chơi mạng")

- Bảng `neh-rooms`: mỗi phòng 1 item (`roomId` = mã 4 ký tự, ví dụ `K7QM`), `members` là list (tối đa 8), TTL 6 giờ.
- `POST /api/rooms` tạo phòng (chủ phòng = người gọi); `GET /api/rooms` danh sách phòng mở; `GET /api/rooms/{code}`; `POST .../join` (điều kiện `size(members) < maxPlayers`), `.../leave` (chủ rời → đóng phòng), `.../ready`, `.../start` (chỉ chủ phòng, `OPEN → PLAYING`).
- Mỗi thay đổi phát `RoomUpdated` lên bus → `events-fanout` gửi `{type:"room", code, event, ...}` tới WebSocket của mọi thành viên.
- Chat phòng: WebSocket action `room_chat {room, text}` (chỉ thành viên; lưu vào `chat` với `roomId = room#<CODE>`, TTL 7 ngày; phát lại chỉ cho thành viên). Lịch sử: `GET /api/chat?room=CODE`.
- Game Godot: menu **Chơi mạng** → `scripts/online/online_panel.gd` (tạo phòng / tìm phòng / vào mã / sẵn sàng / bắt đầu / chat). **Cửa hàng** dùng cùng client, cùng ví với tài khoản.

## Máy chủ game Godot (EC2) + sảnh/trận Đêm 1

```
Game Godot (client)                                   EC2 t3.small (AL2023, 13.215.43.186)
  Cognito guest sign-in ──► CloudFront /api/me ◄──┐    neh-server.service:
  GET /api/server ──► state stopped? ─► POST /api/server/wake (JWT) → EC2 StartInstances
  ENet UDP 7777 (room create/join/ready/start) ────┼──► Godot headless --server --port 7777
   ├─ lobby: rooms (code 4 ký tự), chat, ready, start,   ├─ xác thực token: gọi {API}/api/me (tên/skin/đồ)
   │  start → load scenes/school_runtime.tscn            ├─ 1 trận cùng lúc: server_match.gd dựng
   ├─ client chạy Đêm 1 cục bộ (điều khiển nhân vật)    │  school_runtime.tscn headless, mỗi client là
   │  gửi vị trí/trạng thái 15 Hz, sự kiện tiếng động   │  net_puppet.gd; guard_hunter + hunt_team chạy thật
   └─ nhận snapshot 10 Hz: bác bảo vệ, đồng đội,        ├─ 10 Hz gửi sGuard/vị trí/trạng thái/đồng hồ
      trạng thái bị bắt/nhốt/cứu, đồng hồ 06:00          └─ ghi /var/lib/neh-server/idle → timer tự tắt
```

- **Lobby** nằm trên máy chủ Godot (không phải bảng `neh-rooms` của serverless — bảng đó vẫn giữ cho web
  show-tech). Mọi thao tác đều qua RPC ENet trong `scripts/net/net_rpc.gd`; server kiểm tra token bằng
  `GET /api/me` nên tên/skin/ví luôn khớp tài khoản Cognito.
- **Trận Đêm 1**: server dựng đúng cảnh trường; mỗi người chơi là một puppet (vị trí client gửi lên, luật
  thì server quyết). Client chỉ điều khiển nhân vật mình, đồng đội là avatar Rocketbox theo skin, bác bảo vệ
  là hình ảnh do server dẫn; bị bắt → nhốt → đồng đội giữ E cứu đi qua sự kiện + snapshot.
- **Chi phí**: `t3.small` on-demand ~0.021 USD/giờ, EIP ~0.005 USD/giờ; với auto-stop 15 phút thì một buổi
  chơi 1 giờ tốn ~0.03–0.05 USD, nằm trong credit FREE tới 2027-04-14.

## Tầng EKS Auto Mode + microservices co giãn (tuỳ chọn)

```
internet ──► NLB neh-catalog ──► Deployment neh-catalog (HPA 2→6 pod) ─┐  ServiceAccount neh-api
internet ──► NLB neh-player  ──► Deployment neh-player  (HPA 2→5 pod) ─┤── Pod Identity ──► DynamoDB
                                                                       │  (players, inventory, shop,
             EKS Auto Mode: Karpenter tự thêm/bớt node, metrics-server │   leaderboard, rooms, stats)
             HPA đọc CPU từ metrics-server, scaleDown 120s             ┘
```

- Root Terraform riêng `infra/eks/` (S3 state `eks/terraform.tfstate`) để dựng/huỷ không đụng stack
  chính; **không bật thường trực** vì control plane 0.10 USD/giờ (~72 USD/tháng). `scripts/eks_up.sh`
  / `eks_down.sh` bật/tắt cho buổi demo; một buổi 1–2 giờ ~0.2–0.4 USD.
- `services/eks/catalog` phục vụ đọc dữ liệu thật (`/shop`, `/leaderboard`, `/rooms`), `services/eks/player`
  xác thực Cognito JWT qua JWKS và ghi `/equip`, `/profile`; cả hai có `/health` và `/work` (vòng băm CPU
  để đo auto-scaling). Image linux/amd64 build từ `public.ecr.aws/docker/library/node:22-alpine`.
- Chi tiết cách chạy, kiểm chứng HPA/NLB và chi phí: [EKS.md](EKS.md).

## Bảo mật / quyền

- Người chơi chỉ có token Cognito; mọi route ghi dữ liệu cá nhân nằm sau JWT authorizer. `playerId` luôn lấy từ `sub` trong token, không tin body.
- `/api/admin/*` cần header `x-admin-key`, so sánh constant-time với secret trong Secrets Manager (không log khoá).
- `/api/telemetry` công khai nhưng chỉ nhận tên sự kiện hợp lệ, đẩy vào SQS; consumer chỉ ghi `stats`.
- Không lưu IP, không log body; access log chỉ có method/route/status/thời gian.
- IAM: mỗi nhóm Lambda một role, bảng/ARN cụ thể; `execute-api:ManageConnections` dùng wildcard theo account để tránh vòng lặp phụ thuộc Terraform (API ↔ Lambda).

## Chi phí ước tính (ap-southeast-1, tải nhỏ)

| Khoản | /tháng |
| --- | --- |
| AWS WAF (1 WebACL + 2 managed rule group + request) | ~7.00 USD |
| Secrets Manager (1 secret) | 0.40 USD |
| CloudWatch custom metric (2 metric) | 0.60 USD |
| Lambda / API Gateway / DynamoDB / Step Functions / SQS / SNS / EventBridge / Scheduler / S3 / CloudFront / Cognito / X-Ray | ~0 (trong free tier / credit, vài cent nếu vượt) |
| EC2 game server (`t3.small` + EIP, tự tắt khi vắng) | ~0.03 USD/giờ chơi; ≤ ~1–3 USD/tháng nếu dùng thường xuyên |
| EKS Auto Mode + microservices (chỉ khi bật bằng `eks_up.sh`) | ~0.2–0.3 USD/giờ: control plane 0.10 + NAT 0.045 + node/NLB |
| **Tổng (WAF bật, serverless)** | **~8 USD/tháng** |
| **Tổng (WAF tắt: `enable_waf=false`)** | **~1 USD/tháng** |

Credit ~200 USD (hết hạn 2027-04-14) đủ dùng tới hạn mà không phát sinh tiền. Sau khi hết hạn, tài khoản
FREE bị treo nếu không nâng lên Paid — cần quyết định trước 2027-04-14 (hoặc `terraform destroy`).

## Huỷ

```sh
terraform -chdir=infra destroy       # xoá toàn bộ stack chính + EC2 game server + EIP + bucket artifact (giữ state bucket + lock table)
terraform -chdir=infra/bootstrap destroy
```

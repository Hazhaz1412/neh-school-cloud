# Kế hoạch — NEH School Online (show-tech AWS)

Mục tiêu: thêm chức năng **online** cho NEH School để show-tech, dùng **càng nhiều dịch vụ AWS càng tốt**,
toàn bộ hạ tầng **as-code (Terraform)**, quy mô **nhỏ — serverless — chi phí thấp** (≤ ~8 USD/tháng có WAF,
< 1 USD/tháng khi tắt WAF), tài khoản AWS `227281812960` (astrialtech, gói FREE, credit còn ~$200, hết hạn 2027-04-14),
region `ap-southeast-1`.

Nguyên tắc: mỗi mục trong đây là một checkbox. Mỗi lần quay lại đều đọc `docs/CHECKLIST.md` và chạy lại các lệnh kiểm tra
trước khi tin là đã xong.

## P0 — Khảo sát (xong)

- [x] Xác minh key mới `AKIATJ...DXQI` thuộc account `227281812960`, user `huan` (group `admin`, AdministratorAccess).
- [x] Key đã lưu vào `~/.aws/credentials` profile `astrialtech` và `~/.hermes/.env` (`ASTRIALTECH_AWS_*`), KHÔNG ghi vào repo.
- [x] Gói FREE, credit còn $199.97, hết hạn `2027-04-14`; credit hết thì account bị treo (không phải "free mãi").
- [x] Các dịch vụ dự kiến đều gọi API được trên gói FREE: Scheduler, Step Functions, WAF, X-Ray, SNS, SQS,
      Secrets Manager, SSM, SES v2, CloudFront, Lambda, Events.
- [x] Account chưa có gì ngoài bucket CloudTrail + 2 budget tạm, nên không đụng gì hiện hữu.
- [x] GitHub `Hazhaz1412` token dùng được; game repo `test-neh-school` local đang sau `origin/main` 1 commit.

## P1 — Thiết kế (xong khi docs/ARCHITECTURE.md + docs/API.md có nội dung)

- [ ] Danh sách thành phần + dịch vụ AWS tham gia (≥ 18 dịch vụ).
- [ ] Sơ đồ kiến trúc (ASCII/mermaid) và luồng mua hàng bằng Step Functions.
- [ ] API spec: HTTP API (auth Cognito JWT), WebSocket API, admin API.
- [ ] Mô hình dữ liệu DynamoDB (bảng, khoá, GSI, stream, TTL).
- [ ] Ước tính chi phí/tháng + bảng bật/tắt WAF.

## P2 — Hạ tầng as-code (Terraform)

- [ ] `infra/bootstrap`: bucket S3 state có versioning + bảng DynamoDB lock (state local).
- [ ] `infra/` root module: backend S3+DynamoDB, provider AWS ~> 6, default_tags.
- [ ] Cognito: User Pool, app client (USER_PASSWORD_AUTH), PreSignUp trigger tự confirm, JWT authorizer.
- [ ] DynamoDB: Players, Saves, Inventory, ShopItems, Orders (stream + GSI), Leaderboard (GSI), Chat (TTL),
      Connections (GSI), News, Stats.
- [ ] Lambda: ~19 hàm Node.js 22 arm64, đóng gói bằng esbuild (`scripts/build.mjs`), log group có retention.
- [ ] API Gateway HTTP API (`/api/*`, JWT authorizer, throttle, access logs) + WebSocket API (`$connect` authorizer, `$disconnect`, `$default`).
- [ ] Step Functions `neh-checkout` (service integration trực tiếp DynamoDB/EventBridge), logging + X-Ray.
- [ ] EventBridge: custom bus `neh-events`, rule fan-out, archive; Scheduler: rotate-shop hằng ngày, snapshot hằng giờ, cleanup hằng tuần.
- [ ] SQS telemetry + DLQ (Lambda consumer), SNS `neh-alerts` (CloudWatch alarm/Budget action).
- [ ] S3 website bucket + OAC + CloudFront (default → S3, `/api/*` → API Gateway, SecurityHeadersPolicy, lỗi 403/404 → index.html).
- [ ] WAF (scope CLOUDFRONT, us-east-1, managed rules + rate-based) gắn CloudFront, có biến `enable_waf`.
- [ ] Secrets Manager (admin key) + SSM Parameter Store (config).
- [ ] CloudWatch: log groups, alarms (5xx API, Lambda errors, DLQ), dashboard, metric filter; Budget $10 + alert.
- [ ] `terraform validate` + `terraform plan` sạch (không còn thay đổi).

## P3 — Backend

- [ ] `backend/src/lib`: reply JSON, lấy claims, db helpers, validation.
- [ ] Handlers: health, shop, news, leaderboard, me, save, score, shop-buy, orders, chat, presence, telemetry, admin.
- [ ] Triggers: cognito-presignup, ws-authorizer, ws-connect, ws-disconnect, ws-message, events-fanout, orders-stream, telemetry-consumer.
- [ ] Jobs: rotate-shop, snapshot-leaderboard, cleanup.
- [ ] Unit test `node --test backend/test` xanh (validation + logic thuần, không cần AWS).

## P4 — Trang show-tech (web/)

- [ ] `web/index.html`, `app.js`, `style.css`: đăng ký/đăng nhập (Cognito), Tiệm (mua → poll order),
      Túi đồ, Bảng xếp hạng, Bảng tin, Chat trực tiếp (WebSocket), Lưu tiến trình, bảng "dịch vụ AWS đang chạy".
- [ ] `web/config.js.tmpl` → Terraform render `config.js` (region, clientId, wsUrl, apiBase=/api).
- [ ] Giao diện giấy kem / mực xanh khớp game; tiếng Việt; tự coi ảnh chụp trước khi nhận xong.

## P5 — Triển khai

- [ ] Bootstrap apply (state bucket + lock table).
- [ ] Build Lambda (esbuild) → `terraform apply` không lỗi.
- [ ] Seed dữ liệu: vật phẩm tiệm (11 món, có món xoay vòng), tin bảng tin, 1 player demo? (không cần).
- [ ] Smoke test `scripts/smoke.mjs` với URL CloudFront thật: toàn bộ PASS.

## P6 — Kiểm chứng thật (không claim từ code)

- [ ] `curl https://<cloudfront>/` → 200 index.html; `/api/health` → 200 JSON.
- [ ] Đăng ký + đăng nhập Cognito qua HTTP thật → có access token.
- [ ] GET /api/me → tạo player; POST /api/me/save → GET lại đúng dữ liệu; version tăng.
- [ ] POST /api/shop/buy → order PENDING → poll → COMPLETED; DynamoDB: tiền trừ, Inventory cộng, Orders COMPLETED.
- [ ] Mua khi không đủ tiền → order FAILED (ConditionalCheckFailed → MarkFailed).
- [ ] POST /api/me/score + GET /api/leaderboard → thấy điểm và rank.
- [ ] WebSocket: kết nối có token, gửi `chat`, nhận broadcast; `$disconnect` xoá connection.
- [ ] POST /api/telemetry → SQS → Lambda → bảng Stats có số; CloudWatch custom metric.
- [ ] Admin API (x-admin-key) đăng tin → News + EventBridge → fanout WS; đổi stock.
- [ ] Scheduler invoke rotate-shop / snapshot-leaderboard (aws scheduler invoke? hoặc `aws lambda invoke`) → S3 snapshot có JSON, invalidation thành công.
- [ ] CloudWatch: alarm OK, dashboard có widget; Budget $10 tồn tại; chi tiêu tháng xem bằng `aws ce`.
- [ ] `aws sfn list-executions` có execution SUCCEEDED.

## P7 — Tích hợp game (NEH-School)

- [ ] `scripts/online/neh_cloud.gd` — client HTTP+WS (Cognito sign-up/in, shop, buy/poll, save, score, leaderboard, chat).
- [ ] `tools/validate_cloud.gd` headless chạy hết luồng với cloud thật → PASS; cần `NEH_CLOUD_API` hoặc `user://neh_cloud.json`.
- [ ] Nút "CỔNG ONLINE" trong menu chính mở panel online (trạng thái, shop xoay vòng, mua, top 5, chat, số online).
- [ ] Chụp ảnh màn hình panel và xem lại trước khi báo xong.
- [ ] `git` nhánh `feat/online-cloud` trên `test-neh-school`, PR mở; không push thẳng `main`.

## P8 — Tài liệu + bàn giao

- [ ] `README.md` (cách deploy, cách test, cách huỷ), `docs/ARCHITECTURE.md`, `docs/API.md`, `docs/CHECKLIST.md`.
- [ ] Đẩy repo `neh-school-cloud` (GitHub), thêm link/PR vào game repo.
- [ ] Chạy lại toàn bộ CHECKLIST lần cuối, báo cáo chi phí thật + việc còn lại.

## Ghi chú quyết định

- **EKS Auto Mode + microservices co giãn** (`infra/eks/`, `services/eks/*`, `k8s/`): tách state riêng, bật
  bằng `scripts/eks_up.sh` / tắt bằng `scripts/eks_down.sh`; HPA CPU 45% cho 2 Deployment + Karpenter của
  Auto Mode lo node + NLB; đăng ký qua Pod Identity (không có khoá trong pod). Không bật 24/7 vì control
  plane 0.10 USD/giờ (~72 USD/tháng) sẽ vượt credit 199 USD trước 2027-04-14 — demo xong phải down.

- Serverless cho API/tiệm/tài khoản; **EC2 cho máy chủ game Godot** (`t3.small`, `game_server.tf`): màn Đêm 1 cần
  mô phỏng bác bảo vệ + luật bắt/nhốt/cứu tập trung nên phải có tiến trình chạy liên tục. Máy tự tắt sau 15 phút
  vắng người, bật lại bằng `POST /api/server/wake`, vào bằng SSM (không mở SSH); chi phí ~0.02 USD/giờ khi bật.
- Không dùng SES (cần verify domain/email) — để biến `enable_ses = false`, ghi chú đường thêm sau.
- Không có tên miền riêng: dùng domain CloudFront `*.cloudfront.net`; muốn domain riêng chỉ cần thêm ACM (us-east-1) + Route53/alias.
- Không dùng KMS CMK ($1/tháng/key): mã hoá mặc định của AWS (SSE-S3, DynamoDB AWS-owned key) là đủ và miễn phí.

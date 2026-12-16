# NEH School Online — hạ tầng AWS cho chức năng online của NEH School

Backend serverless (AWS, as-code bằng Terraform) cho phần **online** của game NEH School: cửa hàng trực
tuyến, ví + mua hàng qua Step Functions, lưu tiến trình mây, bảng xếp hạng, bảng tin, chat/presence qua
WebSocket và **phòng chơi mạng** (tạo/tìm phòng, sẵn sàng, bắt đầu, chat phòng).

- Trang show-tech: `https://<cloudfront-domain>/` (link lấy từ `terraform output site_url`)
- Tài khoản AWS: `227281812960` (astrialtech), region `ap-southeast-1`, gói FREE (credit hết hạn 2027-04-14)
- Không dùng EC2; 25 Lambda Node 22 arm64; 11 bảng DynamoDB on-demand; ~8 USD/tháng có WAF, ~1 USD/tháng khi tắt WAF

Tài liệu: [kiến trúc](docs/ARCHITECTURE.md) · [API](docs/API.md) · [kế hoạch](docs/PLAN.md) · [checklist kiểm tra](docs/CHECKLIST.md)

## Có gì trong đây

```
infra/                  Terraform: bootstrap (state S3 + lock) và stack chính (180+ tài nguyên)
  bootstrap/main.tf     bucket neh-school-tfstate-227281812960 + bảng neh-school-tflock
  *.tf                  cognito, dynamodb, lambda, api_http, api_ws, stepfunctions (+ checkout.asl.json),
                        messaging, scheduler, storage, observability, security, outputs
backend/
  src/lib/              common (DynamoDB document client, JSON, lỗi), domain (luật thuần), ws (fan-out)
  src/handlers/         25 Lambda handler (.mjs) — esbuild gom thành backend/dist/<tên>/index.mjs
  test/                 node --test cho domain rules
  tools/seed.mjs        nạp hàng cho tiệm + bảng tin
  tools/smoke.mjs       smoke test end-to-end với stack đang chạy
web/                    trang show-tech (HTML/CSS/JS thuần, không build): đăng ký/đăng nhập Cognito,
                        tiệm, túi đồ, lưu mây, xếp hạng, bảng tin, chat WebSocket, bảng dịch vụ AWS
seeds/                  dữ liệu nạp ban đầu
scripts/build.mjs       build Lambda
```

## Deploy

Cần: Terraform ≥ 1.6, Node ≥ 20, AWS credentials trong profile `astrialtech` (region `ap-southeast-1`).

```sh
export AWS_PROFILE=astrialtech AWS_DEFAULT_REGION=ap-southeast-1
export TF_PLUGIN_CACHE_DIR=$HOME/.terraform.d/plugin-cache

# 1. state bucket + lock table (một lần)
terraform -chdir=infra/bootstrap init && terraform -chdir=infra/bootstrap apply -auto-approve

# 2. build Lambda bundles
node scripts/build.mjs

# 3. stack chính
terraform -chdir=infra init && terraform -chdir=infra apply -auto-approve

# 4. dữ liệu mẫu (hàng tiệm + bảng tin)
node backend/tools/seed.mjs

# 5. kiểm tra end-to-end
node backend/tools/smoke.mjs
```

Lấy output:

```sh
terraform -chdir=infra output                      # site_url, ws_url, pool/client id, tên bảng...
aws secretsmanager get-secret-value --secret-id neh-school/admin --query SecretString --output text  # admin key
```

Lưu ý: mỗi lần sửa `backend/` phải chạy lại `node scripts/build.mjs` trước khi `terraform apply`
(archive_file zip `backend/dist`). Sửa `web/` chỉ cần `terraform apply` (Terraform upload lên S3, thêm
invalidation CloudFront nếu sửa `config.js.tmpl`).

## Kiểm thử

```sh
cd backend && npm test            # domain rules (không cần AWS)
node backend/tools/smoke.mjs      # stack thật: Cognito, mua hàng, lưu mây, WS, telemetry, admin, snapshot
cd ../NEH-School && godot --headless --path . --script tools/validate_cloud.gd   # client Godot thật
```

`smoke.mjs` chạy 30+ kiểm tra: trang tĩnh + `config.js`, `/api/health`, cửa hàng, đăng ký/đăng nhập Cognito,
`/api/me`, lưu mây + xung đột phiên bản, mua hàng `PENDING → COMPLETED` qua Step Functions, đơn thiếu tiền
`FAILED / INSUFFICIENT_FUNDS`, bảng xếp hạng, WebSocket chat, telemetry → SQS → DynamoDB, admin API,
snapshot S3/CloudFront.

## Huỷ

```sh
terraform -chdir=infra destroy
terraform -chdir=infra/bootstrap destroy
```

## Ghi chú

- Không có mật khẩu/khoá nào trong repo; `adminKey` sinh ngẫu nhiên và nằm ở Secrets Manager.
- Không có tên miền riêng: dùng domain CloudFront; gắn domain riêng chỉ cần thêm ACM (us-east-1) + Route 53 alias.
- Không dùng SES (`enable_ses=false`), không dùng KMS CMK (mã hoá mặc định của AWS), không dùng EC2.
- Xem [docs/PLAN.md](docs/PLAN.md) để biết việc đã làm và lý do từng quyết định.

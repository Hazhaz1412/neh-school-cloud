# NEH School Online — hạ tầng AWS cho chức năng online của NEH School

Backend cho phần **online** của game NEH School, as-code bằng Terraform trên AWS: serverless (Cognito,
API Gateway HTTP/WS, Lambda, DynamoDB, Step Functions, EventBridge, SQS/SNS, S3/CloudFront, WAF) cho
tài khoản, ví, cửa hàng + **skin**, lưu tiến trình mây, xếp hạng, bảng tin, chat, và một **máy chủ game
Godot headless trên EC2** cho sảnh chờ + màn Đêm 1 chơi chung (bắt/nhốt/cứu thật giữa nhiều người),
và một tầng **EKS Auto Mode + microservices tự co giãn (HPA)** tuỳ chọn cho demo show-tech
(xem [docs/EKS.md](docs/EKS.md) — bật/tắt bằng `scripts/eks_up.sh` / `scripts/eks_down.sh` vì EKS
control plane tính 0.10 USD/giờ).

- Trang show-tech: `https://<cloudfront-domain>/` (link lấy từ `terraform output site_url`)
- Tài khoản AWS: `227281812960` (astrialtech), region `ap-southeast-1`, gói FREE (credit hết hạn 2027-04-14)
- Serverless chính: 26 Lambda Node 22 arm64; 11 bảng DynamoDB on-demand; ~8 USD/tháng có WAF. EC2 chỉ cho máy chủ game `t3.small` (scale-to-zero: Lambda tạo máy từ launch template khi có người bấm tạo/vào phòng qua `/api/server/wake`, máy tự **terminate** sau 5 phút vắng người — lúc rảnh tốn 0 USD, không còn EBS/EIP).

Tài liệu: [kiến trúc](docs/ARCHITECTURE.md) · [API](docs/API.md) · [EKS + autoscaling](docs/EKS.md) · [CI/CD + tự dọn](docs/CICD.md) · [kế hoạch](docs/PLAN.md) · [checklist kiểm tra](docs/CHECKLIST.md)

## Có gì trong đây

```
infra/                  Terraform: bootstrap (state S3 + lock) và stack chính (180+ tài nguyên)
  bootstrap/main.tf     bucket neh-school-tfstate-227281812960 + bảng neh-school-tflock
  *.tf                  cognito, dynamodb, lambda, api_http, api_ws, stepfunctions (+ checkout.asl.json),
                        messaging, scheduler, storage, observability, security, game_server, outputs
  game_server_user_data.sh.tftpl  khởi tạo EC2 AL2023: tải bản build Godot từ S3, systemd neh-server, timer tự tắt
backend/
  src/lib/              common (DynamoDB document client, JSON, lỗi), domain (luật thuần), ws (fan-out)
  src/handlers/         26 Lambda handler (.mjs) — esbuild gom thành backend/dist/<tên>/index.mjs
  test/                 node --test cho domain rules
  tools/seed.mjs        nạp hàng cho tiệm + bảng tin
  tools/smoke.mjs       smoke test end-to-end với stack đang chạy
web/                    trang show-tech (HTML/CSS/JS thuần, không build): đăng ký/đăng nhập Cognito,
                        tiệm, túi đồ, lưu mây, xếp hạng, bảng tin, chat WebSocket, bảng dịch vụ AWS
seeds/                  dữ liệu nạp ban đầu (12 món đồ + 6 skin)
scripts/build.mjs       build Lambda
scripts/deploy_server.sh  đẩy bản build Godot (build/server) lên S3 và restart neh-server qua SSM
services/eks/catalog/   microservice Node 22 neh-catalog (shop/leaderboard/rooms read-only + /work)
services/eks/player/    microservice Node 22 neh-player (Cognito JWT, /me, /equip, /profile)
k8s/                    manifest: namespace neh-eks, ServiceAccount neh-api, Deployment+HPA+NLB Service
infra/eks/              Terraform riêng (state eks/terraform.tfstate): VPC, EKS Auto Mode, ECR, Pod Identity, metrics-server
scripts/eks_up.sh       dựng EKS + build/push image + deploy + smoke (tốn ~0.2-0.3 USD/giờ khi bật)
scripts/eks_down.sh     xoá namespace + terraform destroy infra/eks (chỉ tầng EKS, không đụng stack chính)
scripts/eks_deploy.sh   build/push image, kubectl apply, chờ NLB, chạy backend/tools/eks_smoke.mjs
backend/tools/eks_smoke.mjs  smoke thật qua NLB của 2 microservice
backend/tools/eks_load.mjs   bơm tải CPU để xem HPA scale + NLB chia pod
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

# 6. (tuỳ chọn, demo) EKS Auto Mode + microservices tự co giãn — xem docs/EKS.md
./scripts/eks_up.sh          # ~15 phút lần đầu; nhớ ./scripts/eks_down.sh sau khi demo
./scripts/eks_down.sh

# 7. máy chủ game Godot (EC2) — xuất bản Linux x86_64 từ repo game rồi đẩy lên
#    (trong test-neh-school:)
#      godot --headless --path . --export-release "Linux Server" build/server/NEH-School-Server.x86_64
#    (trong repo này:)
./scripts/deploy_server.sh ../test-neh-school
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

`smoke.mjs` chạy 45 kiểm tra: trang tĩnh + `config.js`, `/api/health`, `/api/server` (EC2 game server),
cửa hàng (18 món, 6 skin), đăng ký/đăng nhập Cognito, `/api/me`, lưu mây + xung đột phiên bản, mua hàng
`PENDING → COMPLETED` qua Step Functions, đơn thiếu tiền `FAILED / INSUFFICIENT_FUNDS`, mua + mặc skin /
chặn skin chưa mua / đổi tên, bảng xếp hạng, WebSocket chat, telemetry → SQS → DynamoDB, admin API,
snapshot S3/CloudFront.

CI/CD: push `main` (hoặc Actions → *Deploy cloud stack*) sẽ build Lambda + `terraform apply` + seed + health check.
Game server do workflow *Deploy game server* bên repo game đẩy build qua S3 + SSM; máy tự **terminate** sau
**5 phút** vắng người (`game_server_idle_minutes = 5`), người đầu tiên bấm tạo/tìm/vào phòng sẽ gọi
Lambda `POST /api/server/wake` để tạo máy mới từ launch template (scale-to-zero). Chi tiết: [docs/CICD.md](docs/CICD.md).

Tầng EKS: `./scripts/eks_up.sh` tự chạy `backend/tools/eks_smoke.mjs` (14 checks: health, đọc DynamoDB,
Cognito JWT, rename, equip, chặn skin chưa mua). Scale demo: `node backend/tools/eks_load.mjs
"$NEH_EKS_CATALOG_URL" 90 30 400000` trong lúc xem `kubectl -n neh-eks get hpa,pods`.

Trên game repo (`test-neh-school`):
`godot --headless --path . --script tools/validate_online_play.gd` (máy chủ local) hoặc
`NEH_ONLINE_HOST=13.215.43.186 NEH_ONLINE_PORT=7777 godot --headless --path . --script tools/validate_online_play.gd`
(chạy thật qua EC2): 2 client headless đăng nhập, tạo/vào phòng bằng mã, bắt đầu, vào Đêm 1, đồng bộ
bác bảo vệ/đồng đội/đồng hồ, bị bắt → nhốt → đồng đội giữ E cứu.

## Huỷ

```sh
terraform -chdir=infra destroy
terraform -chdir=infra/bootstrap destroy
```

## Ghi chú

- Không có mật khẩu/khoá nào trong repo; `adminKey` sinh ngẫu nhiên và nằm ở Secrets Manager.
- Không có tên miền riêng: dùng domain CloudFront; gắn domain riêng chỉ cần thêm ACM (us-east-1) + Route 53 alias.
- Không dùng SES (`enable_ses=false`), không dùng KMS CMK (mã hoá mặc định của AWS).
- EC2 có nhiều nhất 1 máy `t3.small` chạy Godot headless (UDP 7777, public IP động đọc từ `/api/server`, không mở SSH — vào bằng SSM);
  `terraform destroy` xoá launch template + Security Group. Máy tự terminate sau `game_server_idle_minutes` (mặc định 5) phút vắng người.
- Xem [docs/PLAN.md](docs/PLAN.md) để biết việc đã làm và lý do từng quyết định.

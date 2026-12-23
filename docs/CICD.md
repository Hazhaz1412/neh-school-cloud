# CI/CD (GitHub Actions) + tự dọn máy chủ

## Tổng quan

| Repo | Workflow | Khi nào chạy | Làm gì |
| --- | --- | --- | --- |
| `neh-school-cloud` | `.github/workflows/ci.yml` | PR, push `main` | `npm ci` + test backend, bundle Lambda, `terraform validate` cho `infra/` và `infra/eks/` (không cần AWS) |
| `neh-school-cloud` | `.github/workflows/deploy.yml` | push `main`, `workflow_dispatch` | build Lambda → `terraform apply infra/` → seed DynamoDB → health check, ghi URL vào Step Summary |
| `test-neh-school` | `.github/workflows/deploy-server.yml` | `workflow_dispatch`, tag `server-v*` | tải Godot 4.7.2 + export templates → export `Linux Server` → upload S3 → `aws ssm send-command` restart `neh-server` trên EC2 |

Domain cố định: **https://neh.astrialtech.com** (Cloudflare zone `astrialtech.com` → CNAME CloudFront; ACM cert
DNS-validated trong Cloudflare; token Cloudflare lưu SSM SecureString `/neh-school/cloudflare-api-token`,
workflow deploy đọc vào `CLOUDFLARE_API_TOKEN`).

Xác thực AWS bằng **GitHub OIDC**, không lưu access key trong GitHub: role
`arn:aws:iam::227281812960:role/neh-school-github-actions` (tạo bởi `infra/cicd/`, chỉ tin
`repo:Hazhaz1412/neh-school-cloud` nhánh `main` và `repo:Hazhaz1412/test-neh-school` nhánh `main`/tag).

## Khởi tạo một lần (đã làm trong account astrialtech)

```sh
# Terraform state bucket + lock table (giữ lại, không bị teardown)
cd neh-school-cloud
AWS_PROFILE=astrialtech terraform -chdir=infra/bootstrap init
AWS_PROFILE=astrialtech terraform -chdir=infra/bootstrap apply -auto-approve
# GitHub OIDC provider + role deploy
AWS_PROFILE=astrialtech terraform -chdir=infra/cicd init
AWS_PROFILE=astrialtech terraform -chdir=infra/cicd apply -auto-approve
```

## Deploy

- **Cloud stack**: push lên `main` hoặc GitHub → Actions → *Deploy cloud stack* → Run workflow.
  Workflow in ra `site_url` = `https://neh.astrialtech.com` (Terraform tự tạo ACM cert, record DNS
  validation + CNAME Cloudflare); CloudFront hostname vẫn xem được qua output `site_url_cloudfront`.
- **Game server**: sau khi cloud stack đã có (có SSM param `/neh-school/game-artifacts-bucket`),
  GitHub → `test-neh-school` → Actions → *Deploy game server* → Run workflow (hoặc push tag `server-v1`).
  Workflow tự bật EC2 nếu đang stop, chờ SSM Online, đẩy build và restart systemd.

## Tự dọn / bật máy chủ game (tiết kiệm chi phí)

- Game server ghi `/var/lib/neh-server/idle` (`busy` khi có người/đang trận, timestamp khi rảnh).
  Timer `neh-idle.timer` kiểm tra **mỗi 1 phút**; quá **5 phút** không ai chơi (biến
  `game_server_idle_minutes = 5`) thì máy tắt hẳn → EC2 instance **terminate** (scale-to-zero:
  không còn EBS, public IPv4 hay Elastic IP nào phải trả tiền lúc rảnh).
- Khi mở *Chơi mạng* mà chưa có máy chủ, game **không tự bật** ngay: sảnh hiện nút và thông báo.
  Người đầu tiên bấm **TẠO PHÒNG MỚI / TÌM PHÒNG / VÀO BẰNG MÃ** → game gọi
  `POST /api/server/wake` (API Gateway → Lambda `api-server`, đã xác thực Cognito) → Lambda khoá
  `neh-locks` rồi gọi `ec2:RunInstances` từ launch template `neh-school-game-server-*` → game chờ tới
  khi `/api/server` báo `running` (~45–60 giây), đọc IP mới rồi tự tạo/vào phòng.
- Chơi xong, không còn ai kết nối: sau ~5 phút instance tự terminate. Máy đang stopped từ trước thì
  wake gọi `ec2:StartInstances` như cũ.

## Dọn toàn bộ tài nguyên

```sh
cd neh-school-cloud
AWS_PROFILE=astrialtech ./scripts/teardown.sh
```

Script xoá tầng EKS (`scripts/eks_down.sh`: namespace + NLB + VPC/EKS/ECR) rồi `terraform destroy`
stack chính (Lambda, API Gateway, DynamoDB, Cognito, CloudFront, S3, SQS/SNS, Step Functions,
EC2 game server, EIP, budget...). **Giữ lại** state bucket + lock table (`infra/bootstrap`) và
OIDC role (`infra/cicd`) để workflow deploy dựng lại được. Deploy lại bằng *Deploy cloud stack*
rồi *Deploy game server* như trên.

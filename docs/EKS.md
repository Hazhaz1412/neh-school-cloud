# EKS Auto Mode + microservices tự động co giãn

Stack EKS nằm ở root Terraform riêng `infra/eks/` (state `eks/terraform.tfstate`) để có thể dựng lên
demo/test rồi **huỷ riêng** mà không đụng backend serverless + máy chủ game EC2 ở `infra/`.

## Vì sao bật/tắt bằng lệnh

EKS tính **0.10 USD/giờ cho control plane** (chưa kể NAT gateway 0.045 USD/giờ và node Auto Mode). Để
chạy 24/7 sẽ tốn ~72 USD/tháng — hết credit FREE ~199 USD trước hạn 2027-04-14. Vì vậy:

```sh
./scripts/eks_up.sh      # tạo VPC + EKS Auto Mode + ECR + Pod Identity + build/push image + deploy + smoke (~15 phút lần đầu)
./scripts/eks_down.sh    # xoá namespace (NLB) + terraform destroy infra/eks — chỉ phần EKS
```

Một buổi demo 1–2 giờ tốn khoảng **0.2–0.4 USD**. Stack chính (`infra/`) không bị ảnh hưởng.

## Kiến trúc

```
                         Internet (HTTP :80)
                         ┌───────────────┐        ┌───────────────┐
                         │ NLB neh-catalog│        │ NLB neh-player│    ← EKS Auto Mode tự tạo từ Service type=LoadBalancer
                         └──────┬────────┘        └──────┬────────┘
                    ┌───────────┴──────────┐  ┌──────────┴───────────┐
                    │ Deployment neh-catalog│  │ Deployment neh-player│  HPA: 2→6 / 2→5 pod, CPU 45%
                    │ /health /shop         │  │ /health /me (Cognito JWT)
                    │ /leaderboard /rooms   │  │ /equip /profile
                    │ /work (CPU test)      │  │ /work (CPU test)
                    └───────────┬──────────┘  └──────────┬───────────┘
                                │  ServiceAccount neh-api (EKS Pod Identity, không có key trong pod)
                                └──────────────► DynamoDB: neh-players, neh-inventory, neh-shop-items,
                                                 neh-leaderboard, neh-rooms, neh-stats
Node: EKS Auto Mode (Karpenter) tự thêm/bớt node theo pod; ECR repo neh-school/eks-catalog, neh-school/eks-player.
```

- `infra/eks/main.tf`: VPC riêng 10.42.0.0/16 (3 AZ, private + public subnet có tag `kubernetes.io/role/elb`,
  1 NAT gateway), `terraform-aws-modules/eks/aws ~> 21` với `compute_config.enabled = true`
  (`node_pools = ["general-purpose"]` → **EKS Auto Mode**: Karpenter quản lý node, scale-to-workload,
  tự tạo NLB/ALB, Pod Identity agent có sẵn), addon `metrics-server`, 2 ECR repo, IAM role
  `neh-school-eks-pods` (Pod Identity) có quyền đọc/ghi đúng 6 bảng DynamoDB.
- `services/eks/catalog/` — microservice Node 22 **neh-catalog** (read-only): `/shop` (18 món + 6 skin),
  `/leaderboard`, `/rooms`, `/work`. Dùng chung dữ liệu DynamoDB với Lambda.
- `services/eks/player/` — microservice Node 22 **neh-player**: xác thực **Cognito access token bằng JWKS**
  (`aws-jwt-verify`), `GET /me`, `POST /equip`, `POST /profile` ghi DynamoDB như `api-me`.
- `k8s/00-namespace.yaml`, `k8s/catalog.yaml`, `k8s/player.yaml`: namespace `neh-eks`, ServiceAccount
  `neh-api`, Deployment 2 replica, Service `LoadBalancer` (NLB internet-facing), HPA `autoscaling/v2`
  CPU 45% (min 2, max 6/5), probes `/health`, resources requests/limits.
- `scripts/eks_deploy.sh`: build image linux/amd64, push ECR, `kubectl apply` manifest đã điền biến,
  chờ rollout + NLB, lưu URL vào `/tmp/neh_eks_urls.env`, chạy `backend/tools/eks_smoke.mjs`.
- `backend/tools/eks_smoke.mjs`: 14 kiểm tra thật qua NLB (health, DynamoDB reads, Cognito JWT, rename,
  equip, chặn skin chưa mua).
- `backend/tools/eks_load.mjs`: bơm tải CPU vào `/work` để chứng minh HPA scale và NLB chia request
  cho nhiều pod.

## Kiểm chứng auto-scaling

```sh
source /tmp/neh_eks_urls.env
kubectl --context neh-eks -n neh-eks get deploy,hpa,pods -o wide
# bơm tải ~90 giây (30 worker, mỗi request 400k vòng SHA-256):
node backend/tools/eks_load.mjs "$NEH_EKS_CATALOG_URL" 90 30 400000 &
sleep 45; kubectl --context neh-eks -n neh-eks get hpa,pods
wait
kubectl --context neh-eks -n neh-eks get hpa,pods
# chờ ~2-3 phút không tải: HPA hạ dần về min 2 replica, Auto Mode gom node
```

Kết quả kiểm chứng thật (2026-12-19, account 227281812960, region ap-southeast-1):

- `eks_smoke.mjs`: **14/14 PASS** qua 2 NLB công khai (đọc shop/leaderboard/rooms từ DynamoDB thật, Cognito
  sign-up → JWT → `/me` tạo player 300$, `/profile` đổi tên, `/equip` skin mặc định, `/equip` skin chưa mua
  trả 403 `NOT_OWNED`).
- Bơm tải `/work?rounds=200000` với 16 kết nối trong 105 giây: 2322 request, 0 lỗi, ~22 req/s; CPU
  `neh-catalog` lên **349%/45%**; HPA ghi event `SuccessfulRescale New size: 4` rồi `New size: 6` (đủ max)
  trong vòng ~50 giây; 6 pod Running trải trên 2 node mà Auto Mode đã tự cấp (không cần node group thủ công).
- Sau khi ngừng tải, CPU về 1%, HPA hạ dần 6 → 4 → 3 → 2 pod theo `scaleDown` (stabilization 120s,
  tối đa 1 pod/60s). NLB chia request cho các pod (trường `pods` trong output `eks_load.mjs`).

## Chi phí & dọn dẹp

| Khoản (khi đang bật) | /giờ |
| --- | --- |
| EKS control plane | 0.10 USD |
| 1 NAT gateway | 0.045 USD |
| 2 NLB + Auto Mode node (vài pod nhỏ) | ~0.05–0.15 USD |
| **Tổng** | **~0.2–0.3 USD/giờ** |

Luôn chạy `./scripts/eks_down.sh` sau khi demo. Kiểm tra còn sót gì: `aws eks list-clusters`,
`aws ec2 describe-vpcs --filters Name=tag:Name,Values=neh-school-eks-vpc`, `aws elbv2 describe-load-balancers`,
`aws ecr describe-repositories`.

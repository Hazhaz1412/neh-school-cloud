# Checklist kiểm tra lại (chạy mỗi lần quay lại)

Mọi lệnh chạy từ gốc repo `neh-school-cloud`, trừ khi ghi khác.
`export AWS_PROFILE=astrialtech AWS_DEFAULT_REGION=ap-southeast-1`

## 0. Tài khoản / quyền

```sh
aws sts get-caller-identity        # Account phải là 227281812960, user/huan
aws freetier get-account-plan-state # còn credit, hạn 2027-04-14
```

## 1. Hạ tầng as-code

```sh
terraform -chdir=infra/bootstrap state list
terraform -chdir=infra validate
node scripts/build.mjs              # build lại Lambda dist
terraform -chdir=infra plan -detailed-exitcode   # phải exit 0 (không có thay đổi)
```

## 2. Test backend

```sh
cd backend && npm test && cd ..
```

## 3. URL đang sống

```sh
SITE=$(terraform -chdir=infra output -raw site_url)
curl -sI "$SITE/" | head -1                  # HTTP/2 200
curl -s "$SITE/api/health"                   # {"ok":true,...}
node scripts/smoke.mjs "$SITE"               # toàn bộ PASS, exit 0
```

## 4. Dấu vết trong AWS

```sh
aws dynamodb list-tables --query 'TableNames' --output text
aws lambda list-functions --query 'Functions[].FunctionName' --output text | tr '\t' '\n' | grep neh-
aws sfn list-state-machines --query 'stateMachines[].name' --output text
aws scheduler list-schedules --query 'Schedules[].Name' --output text
aws events list-rules --event-bus-name neh-events --query 'Rules[].Name' --output text
aws cloudfront list-distributions --query 'DistributionList.Items[].DomainName' --output text
aws cloudwatch describe-alarms --alarm-name-prefix neh- --query 'MetricAlarms[].[AlarmName,StateValue]' --output text
aws budgets describe-budgets --account-id 227281812960 --query 'Budgets[].BudgetName' --output text
aws logs describe-log-groups --log-group-name-prefix /aws/lambda/neh- --query 'logGroups[].[logGroupName,retentionInDays]' --output text
```

## 5. Tích hợp game

```sh
cd ~/Coding/neh-school/test-neh-school
godot --headless --path . --script tools/validate_cloud.gd          # PASS hết (tài khoản, tiệm, skin, /api/server)
godot --headless --path . --script tools/validate_online_play.gd    # 2 client + máy chủ game local
NEH_ONLINE_HOST=13.215.43.186 NEH_ONLINE_PORT=7777 \
  godot --headless --path . --script tools/validate_online_play.gd  # 2 client + máy chủ EC2 thật
```

## 5b. Máy chủ game Godot (EC2)

```sh
export AWS_PROFILE=astrialtech AWS_DEFAULT_REGION=ap-southeast-1
aws ec2 describe-instances --filters Name=tag:neh-role,Values=game-server \
  --query 'Reservations[].Instances[].[InstanceId,State.Name,PublicIpAddress,InstanceType]' --output text
curl -s $SITE/api/server                                      # state running|stopped + host:port
# bật lại khi đã tự tắt / chưa có máy (scale-to-zero, Lambda tự RunInstances):
TOKEN=...   # Cognito access token (xem smoke.mjs) — POST cần JWT
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}' $SITE/api/server/wake
# SSM (không có SSH):
INSTANCE=$(aws ec2 describe-instances --filters Name=tag:neh-role,Values=game-server \
  Name=instance-state-name,Values=pending,running --query 'Reservations[].Instances[].InstanceId' --output text | awk '{print $1}')
aws ssm send-command --instance-ids $INSTANCE --document-name AWS-RunShellScript \
  --parameters 'commands=["systemctl is-active neh-server","ss -lunp | grep 7777","cat /var/lib/neh-server/idle"]'
# deploy bản game mới:
#   (game repo) godot --headless --path . --export-release "Linux Server" build/server/NEH-School-Server.x86_64
./scripts/deploy_server.sh ../test-neh-school
```

## 5c. EKS Auto Mode + microservices (tuỳ chọn, demo)

```sh
./scripts/eks_up.sh          # ~15 phút: VPC + EKS Auto Mode + ECR + Pod Identity + build/push + deploy + smoke
source /tmp/neh_eks_urls.env
curl -s $NEH_EKS_CATALOG_URL/health ; curl -s $NEH_EKS_CATALOG_URL/shop | head -c 200
curl -s -o /dev/null -w '%{http_code}\n' $NEH_EKS_PLAYER_URL/me      # phải 401 khi thiếu token
kubectl --context neh-eks -n neh-eks get deploy,hpa,pods -o wide
node backend/tools/eks_load.mjs "$NEH_EKS_CATALOG_URL" 90 30 400000   # bơm tải CPU ~90s
kubectl --context neh-eks -n neh-eks get hpa,pods                    # HPA tăng pod > min
./scripts/eks_down.sh        # xoá namespace + destroy infra/eks (không đụng stack chính)
aws eks list-clusters ; aws ec2 describe-vpcs --filters Name=tag:Name,Values=neh-school-eks-vpc
```

Chi tiết: [EKS.md](EKS.md). Đừng để EKS chạy qua đêm: 0.10 USD/giờ control plane sẽ ăn hết credit FREE.

## 6. Chi phí (serverless + EC2 + EKS nếu đang bật)

```sh
aws ce get-cost-and-usage --time-period Start=$(date -u +%Y-%m-01),End=$(date -u +%Y-%m-%d) \
  --granularity MONTHLY --metrics UnblendedCost
```

## Việc thường làm khi sửa

- Sửa Lambda → `node scripts/build.mjs && terraform -chdir=infra apply -auto-approve`
- Sửa web → `./scripts/deploy_web.sh` (sync S3 + invalidate CloudFront)
- Sửa game/scripts server → xuất lại preset "Linux Server" rồi `./scripts/deploy_server.sh ../test-neh-school`
- Sửa Terraform EC2/user-data → `terraform -chdir=infra apply` (user-data đổi sẽ thay instance; artifact đã có trong S3 nên máy mới tự tải)
- Sửa backend xong luôn chạy `npm test` trong `backend/`.

#!/usr/bin/env bash
# Build + push the two microservice images to ECR, apply k8s/ to the EKS Auto Mode cluster and
# wait for the two Network Load Balancers. Ends by running backend/tools/eks_smoke.mjs.
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_PROFILE="${AWS_PROFILE:-astrialtech}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-ap-southeast-1}"
REGION="$AWS_DEFAULT_REGION"
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
CLUSTER=$(terraform -chdir=infra/eks output -raw cluster_name)
CAT_URL=$(terraform -chdir=infra/eks output -raw ecr_catalog_url)
PLAYER_URL=$(terraform -chdir=infra/eks output -raw ecr_player_url)
USER_POOL=$(terraform -chdir=infra output -raw cognito_user_pool_id)
CLIENT_ID=$(terraform -chdir=infra output -raw cognito_client_id)
TAG="$(git rev-parse --short HEAD 2>/dev/null || echo local)-$(date +%m%d%H%M)"
echo "cluster=$CLUSTER  image tag=$TAG"

aws eks update-kubeconfig --name "$CLUSTER" --region "$REGION" --alias neh-eks >/dev/null
KUBECTL=(kubectl --context neh-eks)

aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com" >/dev/null
echo "building neh-catalog…"
docker build --platform linux/amd64 -q -t "${CAT_URL}:${TAG}" services/eks/catalog >/dev/null
docker push -q "${CAT_URL}:${TAG}"
echo "building neh-player…"
docker build --platform linux/amd64 -q -t "${PLAYER_URL}:${TAG}" services/eks/player >/dev/null
docker push -q "${PLAYER_URL}:${TAG}"

TMP=$(mktemp -d)
for f in k8s/*.yaml; do
  sed -e "s#__IMAGE_CATALOG__#${CAT_URL}:${TAG}#g" \
      -e "s#__IMAGE_PLAYER__#${PLAYER_URL}:${TAG}#g" \
      -e "s#__AWS_REGION__#${REGION}#g" \
      -e "s#__USER_POOL_ID__#${USER_POOL}#g" \
      -e "s#__CLIENT_ID__#${CLIENT_ID}#g" \
      "$f" > "$TMP/$(basename "$f")"
done
"${KUBECTL[@]}" apply -f "$TMP/"
rm -rf "$TMP"

echo "waiting for rollouts…"
"${KUBECTL[@]}" -n neh-eks rollout status deploy/neh-catalog --timeout=300s
"${KUBECTL[@]}" -n neh-eks rollout status deploy/neh-player --timeout=300s

wait_lb() {
  local svc="$1"
  local host=""
  for _ in $(seq 1 80); do
    host=$("${KUBECTL[@]}" -n neh-eks get svc "$svc" -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null || true)
    if [ -n "$host" ]; then echo "$host"; return 0; fi
    sleep 5
  done
  echo "no load balancer hostname for $svc yet" >&2
  return 1
}
CAT_HOST=$(wait_lb neh-catalog)
PLAYER_HOST=$(wait_lb neh-player)
{
  echo "export NEH_EKS_CATALOG_URL=http://${CAT_HOST}"
  echo "export NEH_EKS_PLAYER_URL=http://${PLAYER_HOST}"
} > /tmp/neh_eks_urls.env
cat /tmp/neh_eks_urls.env

if [ "${RUN_SMOKE:-1}" = "1" ]; then
  NEH_EKS_CATALOG_URL="http://${CAT_HOST}" NEH_EKS_PLAYER_URL="http://${PLAYER_HOST}" node backend/tools/eks_smoke.mjs
fi

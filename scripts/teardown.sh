#!/usr/bin/env bash
# Destroy all workload resources: EKS tier first (NS/de NLBs via eks_down.sh), then the main
# serverless + EC2 stack. Keeps the Terraform state bucket/lock (infra/bootstrap) and the
# GitHub Actions OIDC role (infra/cicd) so the deploy workflow can rebuild everything.
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_PROFILE="${AWS_PROFILE:-astrialtech}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-ap-southeast-1}"
export TF_PLUGIN_CACHE_DIR="${TF_PLUGIN_CACHE_DIR:-$HOME/.terraform.d/plugin-cache}"

if [ -d infra/eks/.terraform ] || [ -f infra/eks/.terraform.lock.hcl ]; then
  if terraform -chdir=infra/eks state list >/dev/null 2>&1 && [ -n "$(terraform -chdir=infra/eks state list 2>/dev/null)" ]; then
    echo "=== destroying EKS tier ==="
    ./scripts/eks_down.sh
  else
    echo "=== EKS stack empty, skipping ==="
  fi
fi

echo "=== destroying main stack (serverless + EC2 game server) ==="
terraform -chdir=infra init -input=false >/dev/null
terraform -chdir=infra destroy -auto-approve -input=false
rm -f /tmp/neh_eks_urls.env
echo "Done. Kept: Terraform state bucket + lock table (infra/bootstrap) and GitHub Actions role (infra/cicd)."

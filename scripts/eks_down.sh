#!/usr/bin/env bash
# Delete the Kubernetes objects (so Auto Mode removes the NLBs) and destroy the EKS stack.
# Only touches infra/eks — the serverless + EC2 stack in infra/ is left alone.
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_PROFILE="${AWS_PROFILE:-astrialtech}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-ap-southeast-1}"
export TF_PLUGIN_CACHE_DIR="${TF_PLUGIN_CACHE_DIR:-$HOME/.terraform.d/plugin-cache}"

if kubectl config get-contexts neh-eks >/dev/null 2>&1; then
  echo "deleting namespace neh-eks (removes the NLBs)…"
  kubectl --context neh-eks delete namespace neh-eks --wait=true --timeout=180s >/dev/null 2>&1 || true
  kubectl config delete-context neh-eks >/dev/null 2>&1 || true
fi

terraform -chdir=infra/eks destroy -auto-approve -input=false
rm -f /tmp/neh_eks_urls.env
echo "EKS stack destroyed. Serverless + EC2 stack untouched."

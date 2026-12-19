#!/usr/bin/env bash
# Bring the EKS Auto Mode microservices tier up for a demo/test session.
# COST: EKS control plane 0.10 USD/h + NAT gateway 0.045 USD/h + Auto Mode nodes while pods run
# (~0.10-0.20 USD/h total). Run scripts/eks_down.sh when finished.
set -euo pipefail
cd "$(dirname "$0")/.."
export AWS_PROFILE="${AWS_PROFILE:-astrialtech}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-ap-southeast-1}"
export TF_PLUGIN_CACHE_DIR="${TF_PLUGIN_CACHE_DIR:-$HOME/.terraform.d/plugin-cache}"
terraform -chdir=infra/eks init -input=false >/dev/null
terraform -chdir=infra/eks apply -auto-approve -input=false
./scripts/eks_deploy.sh
echo
echo "EKS microservices are up. Remember: scripts/eks_down.sh when the demo is over."

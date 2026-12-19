# EKS Auto Mode cluster + VPC + ECR repos + Pod Identity role for the containerised
# microservices (neh-catalog and neh-player). Cost while up in ap-southeast-1:
#   EKS control plane $0.10/h + 1 NAT gateway $0.045/h + nodes (Auto Mode, scale to workload)
# Destroy with `terraform -chdir=infra/eks destroy` (or scripts/eks_down.sh) when not demoing.

data "aws_availability_zones" "available" {
  filter {
    name   = "opt-in-status"
    values = ["opt-in-not-required"]
  }
}

data "aws_caller_identity" "current" {}

locals {
  cluster_name = "${var.project}-eks"
  azs          = slice(data.aws_availability_zones.available.names, 0, 3)
  tables       = ["neh-players", "neh-inventory", var.shop_table_name, "neh-leaderboard", "neh-rooms", "neh-stats"]
}

module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 6.0"

  name = "${local.cluster_name}-vpc"
  cidr = "10.42.0.0/16"

  azs             = local.azs
  private_subnets = [for k, v in local.azs : cidrsubnet("10.42.0.0/16", 4, k)]
  public_subnets  = [for k, v in local.azs : cidrsubnet("10.42.0.0/16", 8, k + 48)]

  enable_nat_gateway = true
  single_nat_gateway = true

  public_subnet_tags = {
    "kubernetes.io/role/elb"              = 1
    "kubernetes.io/cluster/${local.cluster_name}" = "shared"
  }
  private_subnet_tags = {
    "kubernetes.io/role/internal-elb"     = 1
    "kubernetes.io/cluster/${local.cluster_name}" = "shared"
  }

  tags = { "kubernetes.io/cluster/${local.cluster_name}" = "shared" }
}

module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 21.0"

  name               = local.cluster_name
  kubernetes_version = var.kubernetes_version

  endpoint_public_access                  = true
  enable_cluster_creator_admin_permissions = true

  compute_config = {
    enabled    = true
    node_pools = ["general-purpose"]
  }

  vpc_id     = module.vpc.vpc_id
  subnet_ids = module.vpc.private_subnets

  tags = { "karpenter.sh/discovery" = local.cluster_name }
}

resource "aws_eks_addon" "metrics_server" {
  cluster_name                = module.eks.cluster_name
  addon_name                  = "metrics-server"
  resolve_conflicts_on_create = "OVERWRITE"
  resolve_conflicts_on_update = "OVERWRITE"

  depends_on = [module.eks]
}

resource "aws_ecr_repository" "catalog" {
  name                 = "${var.project}/eks-catalog"
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_repository" "player" {
  name                 = "${var.project}/eks-player"
  image_tag_mutability = "MUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

# Pod Identity: both microservices run under the same service account (neh-api) and read/write
# the same DynamoDB tables the Lambda handlers use — no AWS keys in the images or manifests.
data "aws_iam_policy_document" "pods_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole", "sts:TagSession"]
    principals {
      type        = "Service"
      identifiers = ["pods.eks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "pods" {
  name               = "${var.project}-eks-pods"
  assume_role_policy = data.aws_iam_policy_document.pods_assume.json
}

resource "aws_iam_role_policy" "pods_dynamodb" {
  name = "dynamodb"
  role = aws_iam_role.pods.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:Query", "dynamodb:Scan", "dynamodb:DescribeTable"]
      Resource = flatten([
        for t in local.tables : [
          "arn:aws:dynamodb:${var.aws_region}:${data.aws_caller_identity.current.account_id}:table/${t}",
          "arn:aws:dynamodb:${var.aws_region}:${data.aws_caller_identity.current.account_id}:table/${t}/index/*",
        ]
      ])
    }]
  })
}

resource "aws_eks_pod_identity_association" "api" {
  cluster_name    = module.eks.cluster_name
  namespace       = "neh-eks"
  service_account = "neh-api"
  role_arn        = aws_iam_role.pods.arn
}

# Persistent CI/CD foundation: GitHub Actions OIDC provider + deploy role.
# Not destroyed by scripts/teardown.sh so the deploy workflow can rebuild the stack.
terraform {
  required_version = ">= 1.6.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  backend "s3" {
    bucket       = "neh-school-tfstate-227281812960"
    key          = "cicd/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "ap-southeast-1"
  default_tags {
    tags = {
      Project   = "neh-school"
      ManagedBy = "terraform"
      Layer     = "cicd"
    }
  }
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
}

data "aws_iam_policy_document" "github_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values = [
        "repo:Hazhaz1412/neh-school-cloud:ref:refs/heads/main",
        "repo:Hazhaz1412@*/neh-school-cloud@*:ref:refs/heads/main",
        "repo:Hazhaz1412/test-neh-school:ref:refs/heads/main",
        "repo:Hazhaz1412@*/test-neh-school@*:ref:refs/heads/main",
        "repo:Hazhaz1412@*/test-neh-school@*:ref:refs/tags/*",
      ]
    }
  }
}

resource "aws_iam_role" "github" {
  name                 = "neh-school-github-actions"
  assume_role_policy   = data.aws_iam_policy_document.github_assume.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "github_admin" {
  role       = aws_iam_role.github.name
  policy_arn = "arn:aws:iam::aws:policy/AdministratorAccess"
}

output "role_arn" {
  value       = aws_iam_role.github.arn
  description = "AWS_ROLE_ARN for GitHub Actions workflows"
}

# Separate Terraform root for the EKS microservices tier, so the cluster can be created for a
# demo / test run and destroyed without touching the serverless + EC2 stack in ../.
terraform {
  required_version = ">= 1.6.0"

  backend "s3" {
    bucket       = "neh-school-tfstate-227281812960"
    key          = "eks/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = var.project
      Environment = "prod"
      ManagedBy   = "terraform"
      Component   = "eks-microservices"
    }
  }
}

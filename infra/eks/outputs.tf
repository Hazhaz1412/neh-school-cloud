output "cluster_name" {
  value = module.eks.cluster_name
}

output "cluster_endpoint" {
  value = module.eks.cluster_endpoint
}

output "region" {
  value = var.aws_region
}

output "ecr_catalog_url" {
  value = aws_ecr_repository.catalog.repository_url
}

output "ecr_player_url" {
  value = aws_ecr_repository.player.repository_url
}

output "vpc_id" {
  value = module.vpc.vpc_id
}

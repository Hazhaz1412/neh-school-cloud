# Main stack remote state (bucket + lock table come from infra/bootstrap).
terraform {
  backend "s3" {
    bucket       = "neh-school-tfstate-227281812960"
    key          = "prod/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true
  }
}

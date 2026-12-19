variable "aws_region" {
  type    = string
  default = "ap-southeast-1"
}

variable "project" {
  type    = string
  default = "neh-school"
}

variable "shop_table_name" {
  type    = string
  default = "neh-shop-items"
}

variable "kubernetes_version" {
  description = "EKS control plane version (Auto Mode; check `aws eks describe-cluster-versions`)."
  type        = string
  default     = "1.35"
}

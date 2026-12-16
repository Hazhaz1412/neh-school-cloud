variable "aws_region" {
  type    = string
  default = "ap-southeast-1"
}

variable "project" {
  type    = string
  default = "neh-school"
}

variable "environment" {
  type    = string
  default = "prod"
}

variable "app_version" {
  type    = string
  default = "1.0.0"
}

variable "shop_table_name" {
  type    = string
  default = "neh-shop-items"
}

variable "enable_waf" {
  description = "Attach AWS WAF (managed rules + rate limit) to CloudFront. Costs ~7 USD/month."
  type        = bool
  default     = true
}

variable "enable_ses" {
  description = "Reserved for email receipts; needs a verified SES identity, so off by default."
  type        = bool
  default     = false
}

variable "alert_email" {
  description = "Optional email subscribed to the SNS alerts topic (must confirm the subscription email)."
  type        = string
  default     = ""
}

variable "log_retention_days" {
  type    = number
  default = 14
}

variable "site_bucket_suffix" {
  description = "Suffix to keep the global site bucket name unique."
  type        = string
  default     = "227281812960"
}

variable "lambda_memory_mb" {
  type    = number
  default = 256
}

variable "monthly_budget_usd" {
  type    = number
  default = 10
}

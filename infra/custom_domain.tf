# Stable domain neh.astrialtech.com: ACM certificate (DNS-validated in Cloudflare) + DNS records.
# Cloudflare provider reads CLOUDFLARE_API_TOKEN from the environment (GitHub Actions loads it
# from SSM /neh-school/cloudflare-api-token; locally export it from ~/.hermes/.env).

resource "aws_acm_certificate" "custom" {
  provider          = aws.us_east_1
  domain_name       = var.custom_domain
  validation_method = "DNS"
  tags              = local.tags

  lifecycle {
    create_before_destroy = true
  }
}

resource "cloudflare_dns_record" "acme_validation" {
  for_each = { for dvo in aws_acm_certificate.custom.domain_validation_options : dvo.domain_name => dvo }

  zone_id = var.cloudflare_zone_id
  name    = each.value.resource_record_name
  type    = each.value.resource_record_type
  content = each.value.resource_record_value
  ttl     = 60
  proxied = false
  comment = "ACM DNS validation for ${var.custom_domain}"
}

resource "aws_acm_certificate_validation" "custom" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.custom.arn
  validation_record_fqdns = [for dvo in aws_acm_certificate.custom.domain_validation_options : dvo.resource_record_name]

  timeouts {
    create = "20m"
  }
}

resource "cloudflare_dns_record" "site_cname" {
  zone_id = var.cloudflare_zone_id
  name    = var.custom_domain
  type    = "CNAME"
  content = aws_cloudfront_distribution.site.domain_name
  ttl     = 60
  proxied = false
  comment = "NEH School Online showcase + API (CloudFront)"
}

variable "aws_region" {
  description = "AWS region to deploy resources"
  type        = string
  default     = "us-east-2"
}

variable "environment" {
  description = "Environment name (dev, prod, etc.)"
  type        = string
  default     = "prod"
}

variable "project_name" {
  description = "Project name used as prefix for resources"
  type        = string
  default     = "vehicle-events"
}

variable "alert_email_recipient" {
  description = "Gmail address that will receive Emergency alerts"
  type        = string
}

variable "alert_email_sender" {
  description = "Verified SES sender email (must be verified in SES before use)"
  type        = string
}

variable "api_rate_limit" {
  description = "API Gateway steady-state rate limit in requests per second"
  type        = number
  default     = 15
}

variable "lambda_reserved_concurrency" {
  description = "Maximum concurrent Lambda instances (challenge constraint)"
  type        = number
  default     = 10
}

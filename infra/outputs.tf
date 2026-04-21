output "api_endpoint_url" {
  description = "Full URL for the event-notification endpoint (use this in k6-script.js)"
  value       = "${aws_api_gateway_stage.this.invoke_url}/event-notification"
}

output "sqs_queue_url" {
  description = "URL of the SQS queue receiving events"
  value       = aws_sqs_queue.events.url
}

output "dynamodb_table_name" {
  description = "DynamoDB table storing audit logs"
  value       = aws_dynamodb_table.event_logs.name
}

output "lambda_function_name" {
  description = "Name of the processor Lambda"
  value       = aws_lambda_function.processor.function_name
}

output "lambda_log_group" {
  description = "CloudWatch log group for Lambda operational logs"
  value       = aws_cloudwatch_log_group.lambda.name
}

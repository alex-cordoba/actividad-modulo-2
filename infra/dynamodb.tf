resource "aws_dynamodb_table" "event_logs" {
  name         = "${var.project_name}-logs"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "vehicle_plate"
  range_key    = "timestamp_event"

  attribute {
    name = "vehicle_plate"
    type = "S"
  }

  attribute {
    name = "timestamp_event"
    type = "S"
  }

  attribute {
    name = "event_type"
    type = "S"
  }

  global_secondary_index {
    name            = "EventTypeIndex"
    hash_key        = "event_type"
    range_key       = "timestamp_event"
    projection_type = "ALL"
  }

  point_in_time_recovery {
    enabled = true
  }
}

resource "aws_ses_email_identity" "sender" {
  email = var.alert_email_sender
}

resource "aws_ses_email_identity" "recipient_sandbox" {
  email = var.alert_email_recipient
}

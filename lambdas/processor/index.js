const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { SESClient, SendEmailCommand } = require('@aws-sdk/client-ses');

const region = process.env.AWS_REGION_TARGET || process.env.AWS_REGION;
const TABLE = process.env.DYNAMODB_TABLE;
const SENDER = process.env.SES_SENDER;
const RECIPIENT = process.env.SES_RECIPIENT;

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));
const ses = new SESClient({ region });

async function logEvent({ vehiclePlate, eventType, timestamp, extra = {} }) {
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: {
      vehicle_plate: vehiclePlate,
      timestamp_event: `${timestamp}#${eventType}`,
      event_type: eventType,
      timestamp,
      ...extra,
    },
  }));
}

async function sendEmergencyEmail(event) {
  const subject = `[EMERGENCY] Vehicle ${event.vehicle_plate}`;
  const body = [
    'An emergency event was received.',
    '',
    `Vehicle: ${event.vehicle_plate}`,
    `Latitude: ${event.coordinates?.latitude}`,
    `Longitude: ${event.coordinates?.longitude}`,
    `Status: ${event.status}`,
  ].join('\n');

  const result = await ses.send(new SendEmailCommand({
    Source: SENDER,
    Destination: { ToAddresses: [RECIPIENT] },
    Message: {
      Subject: { Data: subject, Charset: 'UTF-8' },
      Body: { Text: { Data: body, Charset: 'UTF-8' } },
    },
  }));

  return result.MessageId;
}

async function processRecord(record) {
  const event = JSON.parse(record.body);

  if (event.type !== 'Emergency') {
    return;
  }

  const receivedAt = new Date().toISOString();
  await logEvent({
    vehiclePlate: event.vehicle_plate,
    eventType: 'EMERGENCY_RECEIVED',
    timestamp: receivedAt,
    extra: {
      coordinates: event.coordinates,
      status: event.status,
    },
  });

  const messageId = await sendEmergencyEmail(event);
  const sentAt = new Date().toISOString();

  await logEvent({
    vehiclePlate: event.vehicle_plate,
    eventType: 'EMAIL_SENT',
    timestamp: sentAt,
    extra: {
      ses_message_id: messageId,
      received_at: receivedAt,
      latency_ms: new Date(sentAt) - new Date(receivedAt),
    },
  });

  console.log(JSON.stringify({
    level: 'info',
    message: 'emergency_processed',
    vehicle_plate: event.vehicle_plate,
    received_at: receivedAt,
    sent_at: sentAt,
    ses_message_id: messageId,
  }));
}

exports.handler = async (sqsEvent) => {
  const batchItemFailures = [];

  await Promise.all(sqsEvent.Records.map(async (record) => {
    try {
      await processRecord(record);
    } catch (err) {
      console.error(JSON.stringify({
        level: 'error',
        message: 'record_failed',
        messageId: record.messageId,
        error: err.message,
      }));
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }));

  return { batchItemFailures };
};

#!/usr/bin/env tsx

/**
 * Sensor Stream Client
 * 
 * Simulates sensor devices sending network KPI data to WNOC
 * via HTTP Stream Transport with real-time progress monitoring
 */

import crypto from "crypto";

// Configuration
const WNOC_URL = process.env.WNOC_URL || 'http://localhost:5000';
const API_KEY = process.env.WNOC_API_KEY || '';
const API_SECRET = process.env.WNOC_API_SECRET || '';
const DATA_SOURCE_ID = process.env.WNOC_DATA_SOURCE_ID || '';

let currentSessionId: string | null = null;

/**
 * Generate HMAC signature for authentication
 */
function generateHmacSignature(method: string, path: string, body: string = '') {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomUUID();
  
  let bodyHash = '';
  if (body) {
    bodyHash = crypto.createHash('md5').update(body).digest('hex');
  }
  
  const message = `${method}\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`;
  const signature = crypto.createHmac('sha256', API_SECRET).update(message).digest('hex');
  
  return {
    signature: `HMAC-SHA256 ${API_KEY}:${signature}`,
    timestamp,
    nonce
  };
}

/**
 * Generate realistic network KPI data
 */
function generateNetworkKPI() {
  const networkTypes = ['5G', '4G LTE', 'WiFi', '4G'];
  const locations = [
    'Cell Tower NYC-001', 'Cell Tower LA-045', 'Cell Tower CHI-023',
    'Cell Tower MIA-067', 'Cell Tower SEA-012', 'Cell Tower DEN-089'
  ];
  
  const isSuccessful = Math.random() > 0.15; // 85% success rate
  const networkType = networkTypes[Math.floor(Math.random() * networkTypes.length)];
  
  return {
    sessionId: `sensor-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
    networkType,
    startTime: new Date().toISOString(),
    isSuccessful,
    averageSpeed: isSuccessful ? Math.random() * 200 + 50 : Math.random() * 10,
    averageLatency: isSuccessful ? Math.random() * 50 + 10 : Math.random() * 500 + 100,
    packetLoss: isSuccessful ? Math.random() * 2 : Math.random() * 15 + 5,
    dataUsed: Math.random() * 1000 + 100,
    location: locations[Math.floor(Math.random() * locations.length)]
  };
}

/**
 * Send data to WNOC via HTTP Stream Transport
 */
async function sendToWNOC(data: any[]) {
  const path = '/mcp/stream';
  const body = JSON.stringify({
    dataSourceId: DATA_SOURCE_ID,
    sessionId: currentSessionId,
    data
  });
  
  const auth = generateHmacSignature('POST', path, body);
  
  try {
    const response = await fetch(`${WNOC_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': auth.signature,
        'X-Timestamp': auth.timestamp,
        'X-Nonce': auth.nonce,
      },
      body
    });
    
    if (!response.ok) {
      const error = await response.json();
      throw new Error(`HTTP ${response.status}: ${error.message || error.error}`);
    }
    
    const result = await response.json();
    currentSessionId = result.sessionId; // Store for subsequent requests
    
    return result;
  } catch (error) {
    if (error instanceof Error) {
      console.error('❌ Error sending data to WNOC:', error.message);
    }
    throw error;
  }
}

/**
 * Stream network KPI data continuously
 */
async function streamNetworkKPI(options: {
  batchSize?: number;
  intervalSeconds?: number;
  totalBatches?: number;
}) {
  const batchSize = options.batchSize || 5;
  const intervalSeconds = options.intervalSeconds || 10;
  const totalBatches = options.totalBatches || 6;
  
  console.log('\n🌐 Starting Network KPI Stream to WNOC');
  console.log('=====================================');
  console.log(`Target: ${WNOC_URL}`);
  console.log(`Data Source ID: ${DATA_SOURCE_ID}`);
  console.log(`Batch Size: ${batchSize} records`);
  console.log(`Interval: ${intervalSeconds} seconds`);
  console.log(`Total Batches: ${totalBatches}\n`);
  
  let totalRecordsSent = 0;
  let totalRecordsProcessed = 0;
  
  for (let batch = 1; batch <= totalBatches; batch++) {
    console.log(`📦 Batch ${batch}/${totalBatches}:`);
    
    // Generate batch of network KPI data
    const batchData = [];
    for (let i = 0; i < batchSize; i++) {
      batchData.push(generateNetworkKPI());
    }
    
    // Send to WNOC via HTTP Stream Transport
    try {
      const result = await sendToWNOC(batchData);
      totalRecordsSent += batchData.length;
      totalRecordsProcessed += result.recordsProcessed;
      
      console.log(`   ✅ Sent ${batchData.length} records`);
      console.log(`   📊 Processed: ${result.recordsProcessed}, Failed: ${result.recordsFailed}`);
      console.log(`   ⏱️  Duration: ${result.processingTimeMs}ms`);
      console.log(`   🔗 Session ID: ${result.sessionId}\n`);
    } catch (error) {
      console.error(`   ❌ Batch ${batch} failed`);
    }
    
    // Wait before next batch (except for last batch)
    if (batch < totalBatches) {
      console.log(`   ⏳ Waiting ${intervalSeconds} seconds...\n`);
      await new Promise(resolve => setTimeout(resolve, intervalSeconds * 1000));
    }
  }
  
  console.log('✅ Stream Complete!');
  console.log(`📊 Total Records Sent: ${totalRecordsSent}`);
  console.log(`📊 Total Records Processed: ${totalRecordsProcessed}`);
  console.log(`🔗 Final Session ID: ${currentSessionId}\n`);
  console.log(`📊 Check your WNOC dashboard at: ${WNOC_URL}\n`);
  
  return {
    success: true,
    totalRecordsSent,
    totalRecordsProcessed,
    sessionId: currentSessionId
  };
}

/**
 * Main execution
 */
async function main() {
  // Validate configuration
  if (!API_KEY || !API_SECRET || !DATA_SOURCE_ID) {
    console.error('\n' + '='.repeat(70));
    console.error('❌ CONFIGURATION ERROR: Missing SensorStream Credentials');
    console.error('='.repeat(70));
    console.error('\nThe SensorStream client requires API credentials to authenticate.');
    console.error('Without these, all requests will fail with "Missing authentication headers".\n');
    console.error('Required environment variables:');
      console.error(`  ${!DATA_SOURCE_ID ? '❌' : '✅'} WNOC_DATA_SOURCE_ID - Your data source ID (UUID format)`);
    console.error('\nHow to set them:');
    console.error('  export WNOC_API_KEY="ak_..."');
    console.error('  export WNOC_API_SECRET="sk_..."');
    console.error('  export WNOC_DATA_SOURCE_ID="..."');
    console.error('  export WNOC_URL="http://localhost:5000" (optional)');
    console.error('\n📍 Find these credentials in your WNOC dashboard:');
    console.error('   1. Navigate to WNOC → Data Sources tab');
    console.error('   2. Create a new data source or view existing ones');
    console.error('   3. Copy the API Key and Secret (shown only once when created)');
    console.error('   4. Use the Data Source ID from the dashboard');
    console.error('\n' + '='.repeat(70) + '\n');
    process.exit(1);
  }
  
  // Parse command line arguments
  const args = process.argv.slice(2);
  const command = args[0] || 'stream';
  
  if (command === 'stream') {
    // Default: stream 6 batches of 5 records
    await streamNetworkKPI({
      batchSize: parseInt(args[1]) || 5,
      intervalSeconds: parseInt(args[2]) || 10,
      totalBatches: parseInt(args[3]) || 6
    });
  } else if (command === 'batch') {
    // Send single batch
    const count = parseInt(args[1]) || 10;
    console.log(`\n📤 Sending batch of ${count} network KPI records...`);
    
    const batchData = [];
    for (let i = 0; i < count; i++) {
      batchData.push(generateNetworkKPI());
    }
    
    const result = await sendToWNOC(batchData);
    
    console.log(`✅ Batch sent successfully!`);
    console.log(`   Processed: ${result.recordsProcessed}`);
    console.log(`   Failed: ${result.recordsFailed}`);
    console.log(`   Session ID: ${result.sessionId}\n`);
  } else {
    console.error('\n❌ Unknown command:', command);
    console.error('\nUsage:');
    console.error('  tsx sensor-stream-client.ts stream [batchSize] [intervalSec] [totalBatches]');
    console.error('  tsx sensor-stream-client.ts batch [count]');
    console.error('\nExamples:');
    console.error('  tsx sensor-stream-client.ts stream              # Default: 6 batches of 5 records');
    console.error('  tsx sensor-stream-client.ts stream 10 5 12      # 12 batches of 10 records, 5s interval');
    console.error('  tsx sensor-stream-client.ts batch 20            # Single batch of 20 records\n');
    process.exit(1);
  }
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n\n👋 Shutting down sensor stream client...');
  process.exit(0);
});

main().catch((error) => {
  console.error('\n❌ Fatal error:', error);
  process.exit(1);
});

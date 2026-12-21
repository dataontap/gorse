#!/usr/bin/env tsx

/**
 * Sensor MCP Server
 * 
 * This is a Model Context Protocol (MCP) server that simulates
 * sensor devices sending network KPI data to WNOC via HTTP Stream Transport.
 */

import { Server } from "mcp-framework";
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
    console.error('❌ Error sending data to WNOC:', error);
    throw error;
  }
}

/**
 * Create MCP Server
 */
const server = new Server({
  name: "sensor-stream-server",
  version: "1.0.0",
  description: "MCP Server for simulating sensor data streams to WNOC"
});

/**
 * Tool: Stream Network KPI Data
 * Continuously streams network KPI data to WNOC
 */
server.addTool({
  name: "stream_network_kpi",
  description: "Stream network KPI data to WNOC dashboard in real-time",
  parameters: {
    type: "object",
    properties: {
      batchSize: {
        type: "number",
        description: "Number of records to send per batch (default: 5)",
        default: 5
      },
      intervalSeconds: {
        type: "number",
        description: "Seconds between batches (default: 10)",
        default: 10
      },
      totalBatches: {
        type: "number",
        description: "Total number of batches to send (default: 6 = 1 minute)",
        default: 6
      }
    }
  },
  handler: async (args) => {
    const batchSize = args.batchSize || 5;
    const intervalSeconds = args.intervalSeconds || 10;
    const totalBatches = args.totalBatches || 6;
    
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
        console.error(`   ❌ Batch ${batch} failed:`, error);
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
    
    return {
      success: true,
      totalRecordsSent,
      totalRecordsProcessed,
      sessionId: currentSessionId,
      message: `Successfully streamed ${totalRecordsProcessed} network KPI records to WNOC`
    };
  }
});

/**
 * Tool: Send Single Batch
 * Send a single batch of network KPI data
 */
server.addTool({
  name: "send_batch",
  description: "Send a single batch of network KPI data to WNOC",
  parameters: {
    type: "object",
    properties: {
      count: {
        type: "number",
        description: "Number of records to send (default: 10)",
        default: 10
      }
    }
  },
  handler: async (args) => {
    const count = args.count || 10;
    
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
    
    return result;
  }
});

/**
 * Resource: Current Session Status
 */
server.addResource({
  uri: "sensor://session/current",
  name: "Current Session",
  description: "Get current streaming session information",
  mimeType: "application/json",
  handler: async () => {
    return {
      sessionId: currentSessionId,
      wnocUrl: WNOC_URL,
      dataSourceId: DATA_SOURCE_ID,
      connected: currentSessionId !== null
    };
  }
});

/**
 * Start the MCP Server
 */
async function main() {
  // Validate configuration
  if (!API_KEY || !API_SECRET || !DATA_SOURCE_ID || 
      API_KEY.includes('REPLACE') || API_SECRET.includes('REPLACE') || DATA_SOURCE_ID.includes('REPLACE')) {
    console.error('\n' + '='.repeat(70));
    console.error('❌ CONFIGURATION ERROR: Missing SensorStream Credentials');
    console.error('='.repeat(70));
    console.error('\nThe Sensor MCP Server requires API credentials to authenticate.');
    console.error('Without these, all requests will fail with "Missing authentication headers".\n');
    console.error('Required environment variables:');

    console.error(`  ${!DATA_SOURCE_ID || DATA_SOURCE_ID.includes('REPLACE') ? '❌' : '✅'} WNOC_DATA_SOURCE_ID - Your data source ID (UUID format)`);
    console.error('\nHow to set them:');
    console.error('  export WNOC_API_KEY="ak_..."');
    console.error('  export WNOC_API_SECRET="sk_..."');
    console.error('  export WNOC_DATA_SOURCE_ID="..."');
    console.error('  export WNOC_URL="https://your-wnoc.repl.co" (optional)');
    console.error('\n📍 Find these credentials in your WNOC dashboard:');
    console.error('   1. Navigate to WNOC → Data Sources tab');
    console.error('   2. Create a new data source or view existing ones');
    console.error('   3. Copy the API Key and Secret (shown only once when created)');
    console.error('   4. Use the Data Source ID from the dashboard');
    console.error('\n' + '='.repeat(70) + '\n');
    process.exit(1);
  }
  
  console.log('\n🚀 Sensor MCP Server Starting...');
  console.log('=================================\n');
  console.log('Available Tools:');
  console.log('  - stream_network_kpi: Stream network KPI data continuously');
  console.log('  - send_batch: Send a single batch of data');
  console.log('\nAvailable Resources:');
  console.log('  - sensor://session/current: Current session info\n');
  console.log('Server ready! Use MCP client to invoke tools.\n');
  
  // For stdio transport (MCP standard)
  await server.connect({
    transport: 'stdio'
  });
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n\n👋 Shutting down Sensor MCP Server...');
  process.exit(0);
});

main().catch(console.error);

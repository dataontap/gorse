import crypto from 'crypto';

/**
 * Generate HMAC-SHA256 signature for request verification
 */
export function generateHmacSignature(
  secret: string,
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  body?: string
): string {
  // Build the message to sign
  const bodyHash = body ? crypto.createHash('md5').update(body).digest('hex') : '';
  const message = `${method}\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`;
  
  // Create HMAC signature
  const signature = crypto
    .createHmac('sha256', secret)
    .update(message)
    .digest('hex');
  
  return signature;
}

/**
 * Verify HMAC signature with constant-time comparison
 */
export function verifyHmacSignature(
  receivedSignature: string,
  expectedSignature: string
): boolean {
  try {
    // Use constant-time comparison to prevent timing attacks
    return crypto.timingSafeEqual(
      Buffer.from(receivedSignature, 'hex'),
      Buffer.from(expectedSignature, 'hex')
    );
  } catch (error) {
    // If lengths don't match, timingSafeEqual throws
    return false;
  }
}

/**
 * Validate timestamp to prevent replay attacks
 * @param timestamp - Unix timestamp in seconds, milliseconds, microseconds, or nanoseconds
 * @param windowMinutes - Time window in minutes (default: 5 minutes)
 */
export function validateTimestamp(timestamp: string, windowMinutes: number = 5): { valid: boolean; timeDiff: number } {
  try {
    let requestTime = parseInt(timestamp, 10);
    const timestampStr = timestamp.toString();
    
    // Normalize timestamp to seconds based on digit length
    // 10 digits = seconds (e.g., 1730055003)
    // 13 digits = milliseconds (e.g., 1730055003123)
    // 16 digits = microseconds (e.g., 1730055003123456)
    // 19 digits = nanoseconds (e.g., 1730055003123456789)
    if (timestampStr.length >= 19) {
      // Nanoseconds to seconds
      requestTime = Math.floor(requestTime / 1000000000);
    } else if (timestampStr.length >= 16) {
      // Microseconds to seconds
      requestTime = Math.floor(requestTime / 1000000);
    } else if (timestampStr.length >= 13) {
      // Milliseconds to seconds
      requestTime = Math.floor(requestTime / 1000);
    }
    // else: already in seconds (10-12 digits)
    
    const currentTime = Math.floor(Date.now() / 1000);
    const windowSeconds = windowMinutes * 60;
    
    // Check if timestamp is within the acceptable time window
    const timeDiff = Math.abs(currentTime - requestTime);
    return { valid: timeDiff <= windowSeconds, timeDiff };
  } catch (error) {
    return { valid: false, timeDiff: -1 };
  }
}

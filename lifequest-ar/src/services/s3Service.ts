import AWS from 'aws-sdk';
import { logger } from '../utils/logger';
import { ApplicationError } from '../middleware/errorHandler';

// Configure AWS SDK
AWS.config.update({
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  region: process.env.AWS_REGION || 'us-east-1',
});

const s3 = new AWS.S3();
const BUCKET_NAME = process.env.AWS_S3_BUCKET || 'lifequest-ar-assets';

/**
 * Upload file to S3
 */
export const uploadToS3 = async (
  fileName: string,
  fileBuffer: Buffer,
  contentType: string
): Promise<string> => {
  try {
    const params: AWS.S3.PutObjectRequest = {
      Bucket: BUCKET_NAME,
      Key: fileName,
      Body: fileBuffer,
      ContentType: contentType,
      ACL: 'public-read',
    };

    const result = await s3.upload(params).promise();
    logger.info(`File uploaded to S3: ${fileName}`);
    return result.Location;
  } catch (error) {
    logger.error('S3 upload error:', error);
    throw new ApplicationError('Failed to upload file', 500);
  }
};

/**
 * Delete file from S3
 */
export const deleteFromS3 = async (fileUrl: string): Promise<void> => {
  try {
    // Extract key from URL
    const url = new URL(fileUrl);
    const key = url.pathname.substring(1);

    const params: AWS.S3.DeleteObjectRequest = {
      Bucket: BUCKET_NAME,
      Key: key,
    };

    await s3.deleteObject(params).promise();
    logger.info(`File deleted from S3: ${key}`);
  } catch (error) {
    logger.error('S3 delete error:', error);
    throw new ApplicationError('Failed to delete file', 500);
  }
};

/**
 * Generate presigned URL for temporary access
 */
export const generatePresignedUrl = (
  fileName: string,
  expirationSeconds: number = 3600
): string => {
  const params = {
    Bucket: BUCKET_NAME,
    Key: fileName,
    Expires: expirationSeconds,
  };

  return s3.getSignedUrl('getObject', params);
};

/**
 * Check if file exists in S3
 */
export const fileExistsInS3 = async (fileName: string): Promise<boolean> => {
  try {
    await s3
      .headObject({
        Bucket: BUCKET_NAME,
        Key: fileName,
      })
      .promise();

    return true;
  } catch (error: any) {
    if (error.code === 'NotFound') {
      return false;
    }
    throw error;
  }
};

/**
 * List files in S3 directory
 */
export const listS3Files = async (prefix: string): Promise<string[]> => {
  try {
    const params: AWS.S3.ListObjectsV2Request = {
      Bucket: BUCKET_NAME,
      Prefix: prefix,
    };

    const result = await s3.listObjectsV2(params).promise();
    return result.Contents?.map((obj) => obj.Key!) || [];
  } catch (error) {
    logger.error('S3 list error:', error);
    throw new ApplicationError('Failed to list files', 500);
  }
};

export default {
  uploadToS3,
  deleteFromS3,
  generatePresignedUrl,
  fileExistsInS3,
  listS3Files,
};

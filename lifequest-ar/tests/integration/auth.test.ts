import request from 'supertest';
import { app } from '../../src/server';
import { pgPool } from '../../src/config/database';

describe('Authentication API', () => {
  afterAll(async () => {
    await pgPool.end();
  });

  describe('POST /api/v1/auth/register', () => {
    it('should register a new user', async () => {
      const userData = {
        email: 'test@example.com',
        username: 'testuser',
        password: 'Test@123',
        displayName: 'Test User',
      };

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send(userData)
        .expect(201);

      expect(response.body.status).toBe('success');
      expect(response.body.data.user).toHaveProperty('id');
      expect(response.body.data.user.email).toBe(userData.email);
      expect(response.body.data).toHaveProperty('token');
      expect(response.body.data).toHaveProperty('refreshToken');
    });

    it('should reject duplicate email', async () => {
      const userData = {
        email: 'duplicate@example.com',
        username: 'user1',
        password: 'Test@123',
      };

      // Register first time
      await request(app).post('/api/v1/auth/register').send(userData);

      // Try to register again
      const response = await request(app)
        .post('/api/v1/auth/register')
        .send({ ...userData, username: 'user2' })
        .expect(409);

      expect(response.body.status).toBe('error');
    });

    it('should reject weak passwords', async () => {
      const userData = {
        email: 'weak@example.com',
        username: 'weakuser',
        password: 'weak',
      };

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send(userData)
        .expect(400);

      expect(response.body.status).toBe('error');
    });
  });

  describe('POST /api/v1/auth/login', () => {
    const userData = {
      email: 'login@example.com',
      username: 'loginuser',
      password: 'Test@123',
    };

    beforeAll(async () => {
      // Register user for login tests
      await request(app).post('/api/v1/auth/register').send(userData);
    });

    it('should login with correct credentials', async () => {
      const response = await request(app)
        .post('/api/v1/auth/login')
        .send({
          emailOrUsername: userData.email,
          password: userData.password,
        })
        .expect(200);

      expect(response.body.status).toBe('success');
      expect(response.body.data).toHaveProperty('token');
      expect(response.body.data.user.email).toBe(userData.email);
    });

    it('should reject incorrect password', async () => {
      const response = await request(app)
        .post('/api/v1/auth/login')
        .send({
          emailOrUsername: userData.email,
          password: 'WrongPassword@123',
        })
        .expect(401);

      expect(response.body.status).toBe('error');
    });

    it('should reject non-existent user', async () => {
      const response = await request(app)
        .post('/api/v1/auth/login')
        .send({
          emailOrUsername: 'nonexistent@example.com',
          password: 'Test@123',
        })
        .expect(401);

      expect(response.body.status).toBe('error');
    });
  });

  describe('GET /api/v1/auth/me', () => {
    let authToken: string;

    beforeAll(async () => {
      const userData = {
        email: 'me@example.com',
        username: 'meuser',
        password: 'Test@123',
      };

      const response = await request(app)
        .post('/api/v1/auth/register')
        .send(userData);

      authToken = response.body.data.token;
    });

    it('should get current user with valid token', async () => {
      const response = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.status).toBe('success');
      expect(response.body.data.user).toHaveProperty('id');
      expect(response.body.data.user).toHaveProperty('email');
    });

    it('should reject request without token', async () => {
      await request(app).get('/api/v1/auth/me').expect(401);
    });

    it('should reject request with invalid token', async () => {
      await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer invalid_token')
        .expect(401);
    });
  });
});

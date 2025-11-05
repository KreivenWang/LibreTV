import path from 'path';
import express from 'express';
import axios from 'axios';
import cors from 'cors';
import { fileURLToPath } from 'url';
import fs from 'fs';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { Redis } from '@upstash/redis';
import session from 'express-session';
import bcrypt from 'bcrypt';
import rateLimit from 'express-rate-limit';
import { body, validationResult } from 'express-validator';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const config = {
  port: process.env.PORT || 8080,
  password: process.env.PASSWORD || '',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  timeout: parseInt(process.env.REQUEST_TIMEOUT || '5000'),
  maxRetries: parseInt(process.env.MAX_RETRIES || '2'),
  cacheMaxAge: process.env.CACHE_MAX_AGE || '1d',
  userAgent: process.env.USER_AGENT || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
  debug: process.env.DEBUG === 'true',
  upstashRedisUrl: process.env.UPSTASH_REDIS_URL || '',
  upstashRedisToken: process.env.UPSTASH_REDIS_TOKEN || '',
  sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex')
};

const log = (...args) => {
  if (config.debug) {
    console.log('[DEBUG]', ...args);
  }
};

const app = express();

// 初始化 Upstash Redis 客户端
let redis;
if (config.upstashRedisUrl && config.upstashRedisToken) {
  redis = new Redis({
    url: config.upstashRedisUrl,
    token: config.upstashRedisToken
  });
} else {
  console.error('警告: 未设置 UPSTASH_REDIS_URL 和 UPSTASH_REDIS_TOKEN 环境变量，用户管理功能将不可用');
}

// 配置会话中间件
app.use(session({
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000 // 24小时
  }
}));

app.use(cors({
  origin: config.corsOrigin,
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true // 允许发送 cookie
}));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  next();
});

// JSON 解析中间件
app.use(express.json());

// 速率限制中间件
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15分钟
  max: 100, // 限制每个IP 15分钟内最多100个请求
  message: {
    success: false,
    error: '请求过于频繁，请稍后再试'
  }
});

// 应用速率限制到认证路由
app.use('/api/auth/', authLimiter);
app.use('/api/admin/', authLimiter);

function sha256Hash(input) {
  return new Promise((resolve) => {
    const hash = crypto.createHash('sha256');
    hash.update(input);
    resolve(hash.digest('hex'));
  });
}

async function renderPage(filePath, password) {
  let content = fs.readFileSync(filePath, 'utf8');
  if (password !== '') {
    const sha256 = await sha256Hash(password);
    content = content.replace('{{PASSWORD}}', sha256);
  } else {
    content = content.replace('{{PASSWORD}}', '');
  }
  return content;
}

app.get(['/', '/index.html', '/player.html'], async (req, res) => {
  try {
    let filePath;
    switch (req.path) {
      case '/player.html':
        filePath = path.join(__dirname, 'player.html');
        break;
      default: // '/' 和 '/index.html'
        filePath = path.join(__dirname, 'index.html');
        break;
    }
    
    const content = await renderPage(filePath, config.password);
    res.send(content);
  } catch (error) {
    console.error('页面渲染错误:', error);
    res.status(500).send('读取静态页面失败');
  }
});

app.get('/s=:keyword', async (req, res) => {
  try {
    const filePath = path.join(__dirname, 'index.html');
    const content = await renderPage(filePath, config.password);
    res.send(content);
  } catch (error) {
    console.error('搜索页面渲染错误:', error);
    res.status(500).send('读取静态页面失败');
  }
});

// 用户注册接口
app.post('/api/auth/register', [
  body('username').isLength({ min: 3, max: 20 }).withMessage('用户名长度必须在3-20个字符之间'),
  body('password').isLength({ min: 6 }).withMessage('密码长度必须至少6个字符'),
  body('email').optional().isEmail().withMessage('请输入有效的邮箱地址')
], async (req, res) => {
  try {
    // 验证输入
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    if (!redis) {
      return res.status(500).json({ success: false, error: '服务器未配置Redis' });
    }

    const { username, password, email } = req.body;

    // 检查用户名是否已存在
    const existingUser = await redis.hget('users', username);
    if (existingUser) {
      return res.status(400).json({ success: false, error: '用户名已存在' });
    }

    // 加密密码
    const passwordHash = await bcrypt.hash(password, 10);

    // 创建用户对象
    const userId = crypto.randomUUID();
    const user = {
      userId,
      username,
      passwordHash,
      email: email || '',
      upstashConfig: {
        enabled: false,
        token: '',
        url: ''
      },
      createdAt: new Date().toISOString(),
      lastLoginAt: new Date().toISOString()
    };

    // 存储用户到Redis
    await redis.hset('users', username, JSON.stringify(user));

    // 创建会话
    req.session.userId = userId;
    req.session.username = username;

    res.json({ success: true, user: { userId, username, email, upstashConfig: user.upstashConfig } });
  } catch (error) {
    console.error('注册错误:', error);
    res.status(500).json({ success: false, error: '注册失败' });
  }
});

// 用户登录接口
app.post('/api/auth/login', [
  body('username').notEmpty().withMessage('请输入用户名'),
  body('password').notEmpty().withMessage('请输入密码')
], async (req, res) => {
  try {
    // 验证输入
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    if (!redis) {
      return res.status(500).json({ success: false, error: '服务器未配置Redis' });
    }

    const { username, password } = req.body;

    // 检查用户名是否存在
    const userJson = await redis.hget('users', username);
    if (!userJson) {
      return res.status(401).json({ success: false, error: '用户名或密码错误' });
    }

    const user = JSON.parse(userJson);

    // 验证密码
    const passwordMatch = await bcrypt.compare(password, user.passwordHash);
    if (!passwordMatch) {
      return res.status(401).json({ success: false, error: '用户名或密码错误' });
    }

    // 更新最后登录时间
    user.lastLoginAt = new Date().toISOString();
    await redis.hset('users', username, JSON.stringify(user));

    // 创建会话
    req.session.userId = user.userId;
    req.session.username = user.username;

    res.json({ success: true, user: { userId: user.userId, username: user.username, email: user.email, upstashConfig: user.upstashConfig } });
  } catch (error) {
    console.error('登录错误:', error);
    res.status(500).json({ success: false, error: '登录失败' });
  }
});

// 用户登出接口
app.post('/api/auth/logout', (req, res) => {
  try {
    req.session.destroy((err) => {
      if (err) {
        console.error('登出错误:', err);
        return res.status(500).json({ success: false, error: '登出失败' });
      }
      res.clearCookie('connect.sid'); // 清除会话 cookie
      res.json({ success: true });
    });
  } catch (error) {
    console.error('登出错误:', error);
    res.status(500).json({ success: false, error: '登出失败' });
  }
});

// 管理员获取用户列表接口
app.get('/api/admin/users', async (req, res) => {
  try {
    if (!redis) {
      return res.status(500).json({ success: false, error: '服务器未配置Redis' });
    }

    // 验证管理员密码
    const adminPassword = req.query.password;
    if (!adminPassword) {
      return res.status(401).json({ success: false, error: '请提供管理员密码' });
    }

    const passwordMatch = await bcrypt.compare(adminPassword, await sha256Hash(config.password));
    if (!passwordMatch) {
      return res.status(401).json({ success: false, error: '管理员密码错误' });
    }

    // 获取所有用户
    const usersJson = await redis.hvals('users');
    const users = usersJson.map(userJson => {
      const user = JSON.parse(userJson);
      // 不返回敏感信息
      return {
        userId: user.userId,
        username: user.username,
        email: user.email,
        upstashConfig: user.upstashConfig,
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt
      };
    });

    res.json({ success: true, users });
  } catch (error) {
    console.error('获取用户列表错误:', error);
    res.status(500).json({ success: false, error: '获取用户列表失败' });
  }
});

function isValidUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    const allowedProtocols = ['http:', 'https:'];
    
    // 从环境变量获取阻止的主机名列表
    const blockedHostnames = (process.env.BLOCKED_HOSTS || 'localhost,127.0.0.1,0.0.0.0,::1').split(',');
    
    // 从环境变量获取阻止的 IP 前缀
    const blockedPrefixes = (process.env.BLOCKED_IP_PREFIXES || '192.168.,10.,172.').split(',');
    
    if (!allowedProtocols.includes(parsed.protocol)) return false;
    if (blockedHostnames.includes(parsed.hostname)) return false;
    
    for (const prefix of blockedPrefixes) {
      if (parsed.hostname.startsWith(prefix)) return false;
    }
    
    return true;
  } catch {
    return false;
  }
}

// 验证用户会话
function validateSession(req, res, next) {
  if (req.session.userId) {
    next();
  } else {
    res.status(401).json({ success: false, error: '未登录' });
  }
}

// 用户Upstash配置接口
app.post('/api/user/upstash-config', validateSession, [
  body('enabled').isBoolean().withMessage('enabled必须是布尔值'),
  body('token').optional().isString().withMessage('token必须是字符串'),
  body('url').optional().isURL().withMessage('url必须是有效的URL')
], async (req, res) => {
  try {
    // 验证输入
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    if (!redis) {
      return res.status(500).json({ success: false, error: '服务器未配置Redis' });
    }

    const { enabled, token, url } = req.body;
    const username = req.session.username;

    // 获取用户
    const userJson = await redis.hget('users', username);
    if (!userJson) {
      return res.status(404).json({ success: false, error: '用户不存在' });
    }

    const user = JSON.parse(userJson);

    // 更新Upstash配置
    user.upstashConfig = {
      enabled,
      token: enabled ? token || '' : '',
      url: enabled ? url || '' : ''
    };

    // 存储更新后的用户
    await redis.hset('users', username, JSON.stringify(user));

    res.json({ success: true, upstashConfig: user.upstashConfig });
  } catch (error) {
    console.error('更新Upstash配置错误:', error);
    res.status(500).json({ success: false, error: '更新Upstash配置失败' });
  }
});

// 获取用户Upstash配置接口
app.get('/api/user/upstash-config', validateSession, async (req, res) => {
  try {
    if (!redis) {
      return res.status(500).json({ success: false, error: '服务器未配置Redis' });
    }

    const username = req.session.username;

    // 获取用户
    const userJson = await redis.hget('users', username);
    if (!userJson) {
      return res.status(404).json({ success: false, error: '用户不存在' });
    }

    const user = JSON.parse(userJson);

    res.json({ success: true, upstashConfig: user.upstashConfig });
  } catch (error) {
    console.error('获取Upstash配置错误:', error);
    res.status(500).json({ success: false, error: '获取Upstash配置失败' });
  }
});

// 保存观看历史记录接口
app.post('/api/user/viewing-history', validateSession, [
  body('title').notEmpty().withMessage('请输入视频标题'),
  body('url').notEmpty().withMessage('请输入视频URL'),
  body('sourceName').notEmpty().withMessage('请输入来源名称'),
  body('episodeIndex').isInt().withMessage('episodeIndex必须是整数'),
  body('playbackPosition').isInt().withMessage('playbackPosition必须是整数'),
  body('duration').isInt().withMessage('duration必须是整数'),
  body('episodes').isArray().withMessage('episodes必须是数组')
], async (req, res) => {
  try {
    // 验证输入
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: errors.array()[0].msg });
    }

    if (!redis) {
      return res.status(500).json({ success: false, error: '服务器未配置Redis' });
    }

    const userId = req.session.userId;
    const { title, url, sourceName, episodeIndex, playbackPosition, duration, episodes } = req.body;

    // 创建历史记录条目
    const historyItem = {
      title,
      url,
      sourceName,
      episodeIndex,
      playbackPosition,
      duration,
      timestamp: new Date().toISOString(),
      episodes
    };

    // 获取当前观看历史
    const viewingHistoryJson = await redis.get(`viewingHistory:${userId}`);
    let viewingHistory = viewingHistoryJson ? JSON.parse(viewingHistoryJson) : [];

    // 移除相同URL的旧记录
    viewingHistory = viewingHistory.filter(item => item.url !== url);

    // 添加新记录到开头
    viewingHistory.unshift(historyItem);

    // 限制历史记录数量（最多100条）
    if (viewingHistory.length > 100) {
      viewingHistory = viewingHistory.slice(0, 100);
    }

    // 保存到Redis
    await redis.set(`viewingHistory:${userId}`, JSON.stringify(viewingHistory));

    res.json({ success: true, viewingHistory });
  } catch (error) {
    console.error('保存观看历史错误:', error);
    res.status(500).json({ success: false, error: '保存观看历史失败' });
  }
});

// 获取观看历史记录接口
app.get('/api/user/viewing-history', validateSession, async (req, res) => {
  try {
    if (!redis) {
      return res.status(500).json({ success: false, error: '服务器未配置Redis' });
    }

    const userId = req.session.userId;

    // 获取观看历史
    const viewingHistoryJson = await redis.get(`viewingHistory:${userId}`);
    const viewingHistory = viewingHistoryJson ? JSON.parse(viewingHistoryJson) : [];

    res.json({ success: true, viewingHistory });
  } catch (error) {
    console.error('获取观看历史错误:', error);
    res.status(500).json({ success: false, error: '获取观看历史失败' });
  }
});

// 验证代理请求的鉴权
function validateProxyAuth(req) {
  const authHash = req.query.auth;
  const timestamp = req.query.t;
  
  // 获取服务器端密码哈希
  const serverPassword = config.password;
  if (!serverPassword) {
    console.error('服务器未设置 PASSWORD 环境变量，代理访问被拒绝');
    return false;
  }
  
  // 使用 crypto 模块计算 SHA-256 哈希
  const serverPasswordHash = crypto.createHash('sha256').update(serverPassword).digest('hex');
  
  if (!authHash || authHash !== serverPasswordHash) {
    console.warn('代理请求鉴权失败：密码哈希不匹配');
    console.warn(`期望: ${serverPasswordHash}, 收到: ${authHash}`);
    return false;
  }
  
  // 验证时间戳（10分钟有效期）
  if (timestamp) {
    const now = Date.now();
    const maxAge = 10 * 60 * 1000; // 10分钟
    if (now - parseInt(timestamp) > maxAge) {
      console.warn('代理请求鉴权失败：时间戳过期');
      return false;
    }
  }
  
  return true;
}

app.get('/proxy/:encodedUrl', async (req, res) => {
  try {
    // 验证鉴权
    if (!validateProxyAuth(req)) {
      return res.status(401).json({
        success: false,
        error: '代理访问未授权：请检查密码配置或鉴权参数'
      });
    }

    const encodedUrl = req.params.encodedUrl;
    const targetUrl = decodeURIComponent(encodedUrl);

    // 安全验证
    if (!isValidUrl(targetUrl)) {
      return res.status(400).send('无效的 URL');
    }

    log(`代理请求: ${targetUrl}`);

    // 添加请求超时和重试逻辑
    const maxRetries = config.maxRetries;
    let retries = 0;
    
    const makeRequest = async () => {
      try {
        return await axios({
          method: 'get',
          url: targetUrl,
          responseType: 'stream',
          timeout: config.timeout,
          headers: {
            'User-Agent': config.userAgent
          }
        });
      } catch (error) {
        if (retries < maxRetries) {
          retries++;
          log(`重试请求 (${retries}/${maxRetries}): ${targetUrl}`);
          return makeRequest();
        }
        throw error;
      }
    };

    const response = await makeRequest();

    // 转发响应头（过滤敏感头）
    const headers = { ...response.headers };
    const sensitiveHeaders = (
      process.env.FILTERED_HEADERS || 
      'content-security-policy,cookie,set-cookie,x-frame-options,access-control-allow-origin'
    ).split(',');
    
    sensitiveHeaders.forEach(header => delete headers[header]);
    res.set(headers);

    // 管道传输响应流
    response.data.pipe(res);
  } catch (error) {
    console.error('代理请求错误:', error.message);
    if (error.response) {
      res.status(error.response.status || 500);
      error.response.data.pipe(res);
    } else {
      res.status(500).send(`请求失败: ${error.message}`);
    }
  }
});

app.use(express.static(path.join(__dirname), {
  maxAge: config.cacheMaxAge
}));

app.use((err, req, res, next) => {
  console.error('服务器错误:', err);
  res.status(500).send('服务器内部错误');
});

app.use((req, res) => {
  res.status(404).send('页面未找到');
});

// 启动服务器
app.listen(config.port, () => {
  console.log(`服务器运行在 http://localhost:${config.port}`);
  if (config.password !== '') {
    console.log('用户登录密码已设置');
  } else {
    console.log('警告: 未设置 PASSWORD 环境变量，用户将被要求设置密码');
  }
  if (config.debug) {
    console.log('调试模式已启用');
    console.log('配置:', { ...config, password: config.password ? '******' : '' });
  }
});

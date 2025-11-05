// 测试用户管理功能
import fetch from 'node-fetch';

const BASE_URL = 'http://localhost:8080';

// 测试用户注册
async function testUserRegistration() {
    console.log('测试用户注册...');
    const response = await fetch(`${BASE_URL}/api/auth/register`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            username: 'testuser',
            password: 'testpassword',
            email: 'test@example.com'
        })
    });
    const data = await response.json();
    console.log('注册结果:', data);
    return data;
}

// 测试用户登录
async function testUserLogin() {
    console.log('测试用户登录...');
    const response = await fetch(`${BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            username: 'testuser',
            password: 'testpassword'
        })
    });
    const data = await response.json();
    console.log('登录结果:', data);
    return data;
}

// 测试用户登出
async function testUserLogout(token) {
    console.log('测试用户登出...');
    const response = await fetch(`${BASE_URL}/api/auth/logout`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`
        }
    });
    const data = await response.json();
    console.log('登出结果:', data);
    return data;
}

// 测试管理员获取用户列表
async function testAdminGetUsers() {
    console.log('测试管理员获取用户列表...');
    const response = await fetch(`${BASE_URL}/api/admin/users`, {
        method: 'GET',
        headers: {
            'Authorization': `Bearer ${process.env.PASSWORD || 'adminpassword'}`
        }
    });
    const data = await response.json();
    console.log('用户列表:', data);
    return data;
}

// 运行所有测试
async function runTests() {
    console.log('开始测试用户管理功能...\n');
    
    try {
        // 注册用户
        const registerResult = await testUserRegistration();
        if (!registerResult.success) {
            console.log('注册失败，停止测试');
            return;
        }
        
        // 登录用户
        const loginResult = await testUserLogin();
        if (!loginResult.success) {
            console.log('登录失败，停止测试');
            return;
        }
        
        // 登出用户
        await testUserLogout(loginResult.token);
        
        // 管理员获取用户列表
        await testAdminGetUsers();
        
        console.log('\n所有测试完成');
    } catch (error) {
        console.error('测试失败:', error);
    }
}

runTests();
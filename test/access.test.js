import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessPorts, accessUrl, resolveAccess } from '../src/public/access.js';

test('宿主监听和桥接映射使用 NAS 的 TCP 端口', () => {
  const ports = [
    { kind: 'host-listen', proto: 'tcp', port: 8080 },
    { kind: 'mapped', proto: 'tcp', hostPort: 9000, containerPort: 80 },
    { kind: 'mapped', proto: 'tcp', hostPort: 9000, containerPort: 90 },
    { kind: 'mapped', proto: 'udp', hostPort: 9001 },
    { kind: 'internal', proto: 'tcp', containerPort: 9002 },
    { kind: 'mapped', proto: 'tcp', hostPort: 70000 },
  ];
  assert.deepEqual(accessPorts({ status: 'running', ports }, '192.168.1.6'), [8080, 9000]);
  assert.deepEqual(accessPorts({ status: 'exited', ports }, '192.168.1.6'), []);
  assert.deepEqual(accessPorts({ status: 'running', ports }, null), []);
});

test('保存的默认端口失效后须重新选择，IPv6 地址使用括号', () => {
  assert.deepEqual(resolveAccess([8080], null), { port: 8080, protocol: 'http' });
  assert.equal(resolveAccess([8080, 8443], null), null);
  assert.equal(resolveAccess([8080], { port: 8443, protocol: 'https' }), null);
  assert.deepEqual(resolveAccess([8080, 8443], { port: 8443, protocol: 'https' }), { port: 8443, protocol: 'https' });
  assert.equal(accessUrl('2001:db8::6', 8443, 'https'), 'https://[2001:db8::6]:8443/');
  assert.equal(accessUrl('192.168.1.6@other.example', 80), null);
});

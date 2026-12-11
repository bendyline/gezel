import { describe, expect, it } from 'vitest';
import { processStopRefusal } from './shell-guards.js';

describe('commands that stop a program by name', () => {
  it('refuses stopping every copy of a program Gezel or the person shares', () => {
    for (const command of [
      'pwsh -Command "Stop-Process -Name node -Force -ErrorAction SilentlyContinue"',
      'Stop-Process -Force -Name node',
      "spps -Name 'node'",
      'kill -Name node.exe',
      'Get-Process node | Stop-Process -Force',
      'Get-Process -Name python | Stop-Process',
      'taskkill /F /IM node.exe',
      'taskkill /IM "gezel-llama-server.exe" /F',
      'pkill node',
      'pkill -9 node',
      'killall python3',
      'pkill -f node',
      'sleep 1; pkill -f node; echo done',
      'kill -9 -1',
    ]) {
      expect(processStopRefusal(command), command).toMatch(/Blocked by Gezel/);
    }
  });

  it('allows stopping one process, or one by a command line it alone has', () => {
    for (const command of [
      'Stop-Process -Id 4242',
      'kill 4242',
      'kill -9 $(cat server.pid)',
      'pkill -f "node server.js"',
      'pkill -f server.js',
      'Get-Process -Id 4242 | Stop-Process',
      'taskkill /PID 4242 /F',
      'node server.js',
      'npm run kill-port',
      'Stop-Process -Name myserver',
      'pkill nodemon',
    ]) {
      expect(processStopRefusal(command), command).toBeNull();
    }
  });
});

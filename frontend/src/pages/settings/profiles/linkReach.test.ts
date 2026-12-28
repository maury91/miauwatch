import { expect, it } from 'vitest';

import { linkReach } from './linkReach';

it.each([
  ['http://localhost:3000', 'device'],
  ['http://localhost.:3000', 'device'],
  ['http://127.0.0.1:3000', 'device'],
  ['http://[::1]:3000', 'device'],
  ['http://192.168.1.20:3000', 'network'],
  ['http://172.20.0.4', 'network'],
  ['http://[fd12::1]', 'network'],
  ['http://nas.local', 'network'],
  ['http://nas.local.', 'network'],
  ['http://nas.:3000', 'network'],
  ['http://nas:3000', 'network'],
  ['http://172.40.0.4', 'anyone'],
  ['https://fd.example.com', 'anyone'],
  ['https://127.example.com', 'anyone'],
  ['https://10.example.com', 'anyone'],
  ['http://10.0.0.5', 'network'],
  ['http://[::ffff:127.0.0.1]:3000', 'device'],
  ['http://[::ffff:192.168.1.20]', 'network'],
  ['http://[::ffff:8.8.8.8]', 'anyone'],
  ['https://movies.example.com', 'anyone'],
])('says who can open a link to %s', (origin, reach) => {
  expect(linkReach(origin)).toBe(reach);
});

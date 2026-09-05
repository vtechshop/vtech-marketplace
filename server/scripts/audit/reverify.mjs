/**
 * Targeted re-verification.
 *
 * Three checks in the platform run failed while the harness had been running
 * longer than the 15-minute access-token lifetime, so a 401 there proved
 * nothing about the guard being tested. This re-runs exactly those three with
 * a fresh session.
 */

import mongoose from 'mongoose';
import { Actor } from './apiClient.js';
import { connectDatabase, disconnectDatabase } from '../../src/config/database.js';
import Product from '../../src/models/Product.js';

await connectDatabase();

const customer = new Actor('customer');
const login = await customer.login('audit.customer@example.com', 'Str0ngPassword1');
console.log('fresh login ->', login.status);

const anon = new Actor('anon');
const product = await Product.findOne({ status: 'PUBLISHED' }).lean();

const opInject = await customer.post('/customer/cart/items', { productId: { $ne: null }, quantity: 1 });
console.log(
  'operator injection in body  ->',
  opInject.status,
  opInject.code,
  JSON.stringify(opInject.body?.errors ?? opInject.body?.message),
);

const sellerWrite = await customer.post(`/vendor/inventory/${product._id}/adjust`, { setTo: 0, reason: 'audit probe' });
console.log('customer -> seller write    ->', sellerWrite.status, sellerWrite.code);

const adminWrite = await customer.get('/admin/users');
console.log('customer -> admin console   ->', adminWrite.status, adminWrite.code);

const unknown = await anon.get('/no-such-endpoint');
console.log(
  'unknown route               ->',
  unknown.status,
  unknown.code,
  '| stack present:',
  /"stack"/.test(JSON.stringify(unknown.body ?? {})),
  '| NODE_ENV:',
  process.env.NODE_ENV,
);

await disconnectDatabase();
await mongoose.disconnect().catch(() => {});

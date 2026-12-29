#!/usr/bin/env node
// 把模型的隐藏层从 H0 扩到 H1（热启动）：旧单元原样保留，新单元初始"零影响"（出权重 0、旧单元不收新单元输入），
// 训练时再由 ES/BC 把新容量用起来。用法：node tools/expand-hidden.js <inDir> <outDir> <newHidden>
import fs from 'node:fs';
import path from 'node:path';
import { Rnn, serializeModel } from '../src/rnn.js';

const inDir = process.argv[2] || 'models';
const outDir = process.argv[3] || inDir;
const H1 = parseInt(process.argv[4] || '48', 10);
fs.mkdirSync(outDir, { recursive: true });
let seed = 987654321;
const rng = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

for (const team of ['red', 'blue']) {
  const j = JSON.parse(fs.readFileSync(path.join(inDir, team + '.json'), 'utf8'));
  const old = j.spec;
  const spec = { ...old, hiddenDim: H1 };
  const oldNet = new Rnn(old, j.weights);
  const net = new Rnn(spec, null);
  const I = spec.inputDim, H0 = old.hiddenDim, O = spec.outputDim;
  // Wx：旧行原样，新行小随机
  for (let j2 = 0; j2 < H0; j2++) for (let i = 0; i < I; i++) net.p[net.oWx + j2 * I + i] = oldNet.p[oldNet.oWx + j2 * I + i];
  for (let j2 = H0; j2 < H1; j2++) for (let i = 0; i < I; i++) net.p[net.oWx + j2 * I + i] = (rng() * 2 - 1) * 0.05;
  // Wh：旧块原样；旧单元 ← 新单元 的列置 0（初始零影响），新单元行小随机
  for (let r = 0; r < H0; r++) for (let c = 0; c < H0; c++) net.p[net.oWh + r * H1 + c] = oldNet.p[oldNet.oWh + r * H0 + c];
  for (let r = H0; r < H1; r++) for (let c = 0; c < H1; c++) net.p[net.oWh + r * H1 + c] = (rng() * 2 - 1) * 0.05;
  // bh
  for (let k = 0; k < H0; k++) net.p[net.oBh + k] = oldNet.p[oldNet.oBh + k];
  // Wo：旧列原样，新列 0
  for (let o = 0; o < O; o++) for (let k = 0; k < H0; k++) net.p[net.oWo + o * H1 + k] = oldNet.p[oldNet.oWo + o * H0 + k];
  for (let o = 0; o < O; o++) net.p[net.oBo + o] = oldNet.p[oldNet.oBo + o];
  const meta = { ...(j.meta || {}), hiddenDim: H1, params: net.nParams, expandedHiddenFrom: H0 };
  fs.writeFileSync(path.join(outDir, team + '.json'), JSON.stringify(serializeModel(net, meta, j.head)));
  console.log(team, `hidden ${H0} -> ${H1}, params ${net.nParams}`);
}

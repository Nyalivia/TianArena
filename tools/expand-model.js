#!/usr/bin/env node
// 把旧模型"热扩展"到新的输入维度（旧 Wx 列原样保留，新特征列小随机初始化），行为基本不变
// 用法：node tools/expand-model.js <inDir> <outDir>
import fs from 'node:fs';
import path from 'node:path';
import { Rnn, serializeModel } from '../src/rnn.js';
import { CFG } from '../src/config.js';

const inDir = process.argv[2] || 'models';
const outDir = process.argv[3] || inDir;
fs.mkdirSync(outDir, { recursive: true });
for (const team of ['red', 'blue']) {
  const j = JSON.parse(fs.readFileSync(path.join(inDir, team + '.json'), 'utf8'));
  const old = j.spec;
  const spec = { ...old, inputDim: CFG.rnn.inputDim };
  const oldNet = new Rnn(old, j.weights);
  if (old.inputDim === spec.inputDim) {
    fs.writeFileSync(path.join(outDir, team + '.json'), JSON.stringify(j));
    console.log(team, 'already', spec.inputDim);
    continue;
  }
  const net = new Rnn(spec, null);
  const I0 = old.inputDim, I1 = spec.inputDim, H = spec.hiddenDim;
  let seed = 12345;
  const rng = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let j2 = 0; j2 < H; j2++) {
    for (let i = 0; i < I0; i++) net.p[net.oWx + j2 * I1 + i] = oldNet.p[oldNet.oWx + j2 * I0 + i];
    for (let i = I0; i < I1; i++) net.p[net.oWx + j2 * I1 + i] = (rng() * 2 - 1) * 0.02;
  }
  for (let k = 0; k < H * H; k++) net.p[net.oWh + k] = oldNet.p[oldNet.oWh + k];
  for (let k = 0; k < H; k++) net.p[net.oBh + k] = oldNet.p[oldNet.oBh + k];
  for (let k = 0; k < spec.outputDim * H; k++) net.p[net.oWo + k] = oldNet.p[oldNet.oWo + k];
  for (let k = 0; k < spec.outputDim; k++) net.p[net.oBo + k] = oldNet.p[oldNet.oBo + k];
  const meta = { ...(j.meta || {}), expandedFrom: old.inputDim, params: net.nParams };
  fs.writeFileSync(path.join(outDir, team + '.json'), JSON.stringify(serializeModel(net, meta, j.head)));
  console.log(team, `${I0} -> ${I1}`);
}

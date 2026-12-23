import { createHash, randomBytes } from 'node:crypto';
import { transformThinkcarBlocks } from './thinkcar-aes.mjs';

// Diagnose_Audi V29.00, Diagnose.h SW_*_CHK / SW_*_KEY.
const audiFunctions = new Map([
  [0xd29e, '292CBB75CF5FC6A5145187C1'],
  [0x1aeb, '7F5F81A03F6CE341600E33A0'],
  [0x5d38, '3B9EB39043E9F0DE93C5F9A6'],
  [0x9a20, '093D4B5308DE868818C5C0A2'],
  [0xddf3, '35143C6C817995340EED3404'],
  [0x1586, '1018A158B30120EA0C7C3003'],
  [0x5255, '4242DDCB5C9698AA6C43E760'],
  [0x8b97, '3A9FFE0F6D0A5D1D0959C7AA'],
  [0xcc44, '055B21E980E038AB0517F906'],
].map(([checksum, key], index) => [checksum, { key: Buffer.from(key, 'hex'), mode: index + 1 }]));

export function compileThinkcar(project, codec) {
  const mode = project.thinkcarMode;
  const license = project.thinkcarLicenseScenario;
  if (!['off', 'diag2', 'df51'].includes(mode) || !['pass', 'challenge'].includes(license)) {
    throw new Error('Thinkcar 接头模拟或 License 场景无效');
  }
  if (mode === 'off') return undefined;
  if (mode === 'df51' && license === 'challenge') throw new Error('DF51 接头模拟需要选择直接通过场景');
  if (!/^[A-Z0-9]{12}$/i.test(project.name)) throw new Error('Thinkcar 模拟外设名称需要为 12 位序列号');
  const request = codec.encode('request', Buffer.from('2103', 'hex'), { counters: {} });
  const response = codec.encode('response', Buffer.from('610300', 'hex'), { request: request.fields, counters: {} });
  if (request.header.length !== 7 || request.header.subarray(0, 4).toString('hex') !== '55aaf0f8' ||
      response.header.length !== 7 || response.header.subarray(0, 4).toString('hex') !== '55aaf8f0' ||
      codec.requestBodyLimit < 3172) {
    throw new Error('Thinkcar 模拟需要 VCI 消息类型包含在指令体中的协议，完整帧上限至少为 3180 字节');
  }
  return { mode, license, serial: project.name, name: 'Thinkcar · Audi V29.00' };
}

function requireData(condition, message) {
  if (!condition) throw new Error(`Thinkcar Mock：${message}`);
}

function prepareCanSetup(body) {
  // OneToOne_SendDataToEcuGetAnswer: one inner CAN-controller command,
  // followed by the automatic receive-length descriptor (position 2, +4).
  if (body[4] !== 0xff || body[5] !== 1 || body[7] !== 0x55 || body[8] !== 0xaa || body[10] !== 0x60) return null;
  const length = body[6];
  requireData(length >= 7 && body.length === length + 10, 'CAN 初始化内层帧长度无效');
  if (!body.subarray(7 + length).equals(Buffer.from('0003fc', 'hex'))) return null;
  const inner = body.subarray(7, 7 + length);
  if (!inner.subarray(0, 2).equals(Buffer.from('55aa', 'hex')) || inner[3] !== 0x60) return null;
  requireData(inner[2] + 4 === inner.length, 'CAN 初始化帧内长度字段无效');
  requireData(inner.subarray(2).reduce((sum, byte) => sum ^ byte, 0) === 0, 'CAN 初始化帧内 XOR 校验无效');
  const mode = inner[5];
  if (![0, 0xff].includes(mode)) return null;
  let name;
  switch (inner[4]) {
    case 1:
      if (inner.length < 8 || inner[6] > 4 || inner[2] !== 4 + inner[6] * (mode === 0xff ? 4 : 2)) return null;
      name = 'CAN Filter ID Settings';
      break;
    case 2:
      if (inner.length !== 8 || inner[6] < 1 || inner[6] > 12) return null;
      name = 'CAN Baud Rate Settings';
      break;
    case 4:
    case 5:
      if (inner.length !== 7) return null;
      name = inner[4] === 4 ? 'CAN Listen Mode Settings' : 'CAN Communication Line Initialization';
      break;
    default: return null;
  }
  // CAL removes 00; SetCanIOLine checks the inner 55 AA 01 00 01 reply.
  return { name, response: Buffer.from('670100010555aa010001', 'hex') };
}

export function createThinkcarSession(profile, random = randomBytes) {
  let state = { nonce: null, seed: null, proof: false, challengeRequest: null, challenge: null };
  return {
    prepare(body) {
      const command = body.subarray(0, 2).toString('hex');
      const next = { ...state };
      let name;
      let response;
      switch (command) {
        case '2103':
          if (body.length !== 2) return null;
          name = 'Connector Identification';
          response = Buffer.concat([Buffer.from('61030009424c45325749464900000d', 'hex'), Buffer.from(profile.serial + '\0')]);
          break;
        case '2105':
          if (body.length !== 2) return null;
          name = 'Firmware Version';
          response = Buffer.from('610500075630312e30300000075631312e39380000075630312e303000', 'hex');
          break;
        case '212a':
        case '2111':
        case '2505':
        case '2407':
          if (body.length !== 2) return null;
          name = { '212a': 'Connector Idle', '2111': 'Enter Download Mode', '2505': 'Reset Connector', '2407': 'Diagnostic Mode Confirmation' }[command];
          response = Buffer.from([body[0] + 0x40, body[1], 0]);
          if (command === '2505' || command === '2111') Object.assign(next, { nonce: null, seed: null, proof: false });
          break;
        case '2405':
          if (body.length !== 2) return null;
          name = 'Connector Random Number';
          response = Buffer.concat([Buffer.from('64050008', 'hex'), random(8)]);
          break;
        case '2118': {
          if (body[2] !== 2 || body[3] !== 2) return null;
          requireData(body.length > 4, 'License 指令体缺少数据');
          name = 'License Simulation Passed';
          if (profile.mode === 'df51') {
            // PadIIRsa2 checks byte 9 after CBluetooth rewrites 21 17 to 21 18 02 02.
            response = Buffer.from('611800', 'hex');
            break;
          }
          const digest = createHash('sha256').update(body).digest('hex');
          if (profile.license === 'challenge' && (!state.challengeRequest || state.challengeRequest === digest)) {
            name = 'License 04 Re-request';
            next.challengeRequest = digest;
            next.challenge = state.challenge ?? random(5);
            response = Buffer.concat([Buffer.from('61180204', 'hex'), next.challenge]);
          } else {
            response = Buffer.concat([Buffer.from('61180200', 'hex'), random(5)]);
          }
          break;
        }
        case '2117': {
          requireData(body.length >= 6, '文件校验指令体缺少长度字段');
          const contextLength = body.readUInt16BE(2);
          requireData(contextLength > 0 && body.length >= contextLength + 6, '文件校验上下文长度无效');
          const signatureLength = body.readUInt16BE(contextLength + 4);
          requireData(signatureLength > 0 && body.length === contextLength + signatureLength + 6, '文件校验签名长度无效');
          name = 'Diagnostic File Simulation Passed';
          response = Buffer.from('611700', 'hex');
          break;
        }
        case '2701': {
          const operation = body.subarray(2, 4).toString('hex');
          if (operation === '6020' && body.length === 4) {
            name = 'Connector Information';
            response = Buffer.concat([Buffer.from('67010001005208', 'hex'), Buffer.from(profile.serial), Buffer.from('0206000502061100', 'hex')]);
          } else if (operation === '6021' && body.length === 4) {
            name = 'Lower-Level Software Type';
            response = Buffer.from('67010007', 'hex');
          } else if (operation === '6027' && body.length === 4) {
            // GetDBSCarType reads the first data byte after the 00 data marker.
            name = 'Connector Type';
            response = Buffer.from('6701000a', 'hex');
          } else if (operation === '6001') {
            // SetIoParameter can combine IO, baud rate and timing records.
            const lengths = { '6001': 9, '6002': 7, '6003': 7 };
            for (let offset = 2; offset < body.length;) {
              const length = lengths[body.subarray(offset, offset + 2).toString('hex')];
              if (!length || offset + length > body.length) return null;
              offset += length;
            }
            name = 'Communication Line and Parameter Settings';
            response = Buffer.from('6701ff00', 'hex');
          } else if (operation === '6105') {
            const setup = prepareCanSetup(body);
            if (!setup) return null;
            ({ name, response } = setup);
          } else if (operation === '6028') {
            requireData(body.length >= 6, '功能校验指令体缺少模式和长度');
            if (body[4] === 1) {
              requireData(body[5] === 8 && body.length === 14, '随机数请求需要 8 字节参数');
              const nonce = Buffer.from(body.subarray(6));
              requireData([...nonce.subarray(0, 4)].every((index) => index < 16) &&
                [...nonce.subarray(4)].every((position, index) => position <= 12 + index), '随机数索引或密钥位置无效');
              next.nonce = nonce;
              next.seed = Buffer.alloc(16);
              random(8).copy(next.seed);
              next.proof = false;
              name = 'Functional Check Random Number';
              response = Buffer.concat([Buffer.from('670100', 'hex'), next.seed.subarray(0, 8)]);
            } else if (body[4] === 0) {
              requireData(body[5] === 18 && body.length === 24, '功能校验需要 16 字节密文和 2 字节校验码');
              requireData(state.nonce && state.seed, '请先完成 60 28 01 随机数交换');
              const feature = audiFunctions.get(body.readUInt16BE(22));
              requireData(feature, '当前模拟配置缺少该车型功能的校验参数');
              const selected = [...state.nonce.subarray(0, 4)].map((index) => state.seed[index]);
              const requestKey = Buffer.alloc(16);
              requestKey.set(selected);
              state.nonce.copy(requestKey, 4, 4);
              const plaintext = transformThinkcarBlocks(body.subarray(6, 22), requestKey, true);
              requireData(plaintext.toString('ascii').replace(/\0+$/, '') === `AUDI+${feature.mode}+V29.00`,
                '当前模拟配置仅支持 Audi V29.00 的功能校验');
              const responseKey = [...feature.key];
              for (let index = 0; index < 4; index++) responseKey.splice(state.nonce[4 + index], 0, selected[index]);
              response = Buffer.concat([Buffer.from('670100', 'hex'), transformThinkcarBlocks(plaintext, Buffer.from(responseKey))]);
              next.proof = true;
              name = 'Audi Function Simulation Passed';
            } else if (body[4] === 2) {
              requireData(body.length >= 8, 'DLicense 指令体缺少长度字段');
              const length = body.readUInt16BE(6);
              // DBSCarSecurCertf stores the low byte of iReqLen even for long DLicense data.
              requireData(length > 0 && body.length === length + 8 && body[5] === ((length + 2) & 0xff), 'DLicense 数据长度无效');
              requireData(state.proof, '请先完成 60 28 00 功能校验');
              name = 'Model DLicense Simulation Passed';
              response = Buffer.from('6701ff00', 'hex');
            } else return null;
          } else return null;
          break;
        }
        default: return null;
      }
      return { name: `Thinkcar Mock · ${name}`, values: [response], commit: () => { state = next; } };
    },
  };
}

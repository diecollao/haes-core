import { NativeRpc } from './native-rpc.mjs';

const client = new NativeRpc(process.argv[2]);
const efforts = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const models = [];
try {
  await client.initialize();
  let cursor;
  do {
    const result = await client.request('model/list', {limit: 30, includeHidden: false, ...(cursor ? {cursor} : {})}, 4000);
    for (const model of result.data ?? []) {
      const id = model.model ?? model.id;
      const supported = model.supportedReasoningEfforts?.map(item => item.reasoningEffort)
        .filter(effort => efforts.has(effort)) ?? [];
      if (typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(id) && supported.length && !model.hidden) {
        models.push({id, efforts: [...new Set(supported)], default: !!model.isDefault,
          defaultEffort: supported.includes(model.defaultReasoningEffort) ? model.defaultReasoningEffort : supported[0]});
      }
    }
    cursor = result.nextCursor;
  } while (cursor && models.length < 30);
  const unique = new Map(models.map(model => [model.id, model]));
  console.log(JSON.stringify([...unique.values()].slice(0, 30)));
} finally {
  client.close();
}

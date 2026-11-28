import { mkdir, writeFile } from 'node:fs/promises';
import { makeBlueprints } from './circuits.js';

const directory = new URL('./blueprints/', import.meta.url);
await mkdir(directory, { recursive: true });
const catalog = makeBlueprints();
await Promise.all(catalog.map(blueprint => writeFile(new URL(`${blueprint.moduleId}.json`, directory), `${JSON.stringify(blueprint)}\n`)));
await writeFile(new URL('catalog.json', directory), `${JSON.stringify(catalog.map(({ nodes, wires, ...summary }) => summary), null, 2)}\n`);
console.log(`Generated ${catalog.length} reference blueprints.`);

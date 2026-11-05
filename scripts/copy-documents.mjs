import { mkdir, copyFile } from 'node:fs/promises';
const output=new URL('../public/documents/',import.meta.url);
await mkdir(output,{recursive:true});
for(const name of ['architecture.md','environment.md','domain-setup.md','database.md','roadmap.md','development-plan.md','interaction-design.md','source-notes.md','implementation-status.md','workbench-preview.jpg','import-preview.jpg','differences-preview.jpg','cloud-preview.jpg','field-preview.jpg','optional-price-preview.jpg','save-close-preview.jpg','member-preview.jpg']){
  await copyFile(new URL('../docs/'+name,import.meta.url),new URL(name,output));
}
await copyFile(new URL('../api/openapi.json',import.meta.url),new URL('openapi.json',output));
await copyFile(new URL('../database/schema.sql',import.meta.url),new URL('schema.sql',output));
await copyFile(new URL('../database/bootstrap.sql',import.meta.url),new URL('bootstrap.sql',output));
await copyFile(new URL('../database/workspace.sql',import.meta.url),new URL('workspace.sql',output));
await copyFile(new URL('../database/members.sql',import.meta.url),new URL('members.sql',output));
console.log('Project documentation prepared for the private workbench.');

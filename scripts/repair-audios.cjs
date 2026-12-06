#!/usr/bin/env node
'use strict';
const fs=require('node:fs');const path=require('node:path');const root=path.resolve(__dirname,'..');
const defaults=path.join(root,'defaults','data','audio-triggers.json');const active=path.join(root,'data','audio-triggers.json');
function read(file){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return {};}}
const merged={...read(defaults),...read(active)};fs.mkdirSync(path.dirname(active),{recursive:true});fs.writeFileSync(active,`${JSON.stringify(merged,null,2)}\n`,'utf8');

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fabricRange,mavenRange} from '../src/ranges.js';
import {checkMods} from '../src/inspect.js';

test('Maven numeric restrictions preserve inclusive, exclusive and union bounds',()=>{
  assert.equal(mavenRange('1.1','(,1.0],[1.2,)'),false);
  assert.equal(mavenRange('1.2','(,1.0],[1.2,)'),true);
  assert.equal(mavenRange('2.0','[1,2)'),false);
  assert.equal(mavenRange('1.0.0','[1]'),true);
  assert.equal(mavenRange('2-rc1','[1,2)'),null);
  assert.equal(mavenRange('2','[1,2) malformed'),null);
});

test('Fabric ranges handle build metadata, pre-release, wildcard and caret semantics',()=>{
  assert.equal(fabricRange('1.16.5','~1.16.2-alpha.20.28.a'),true);
  assert.equal(fabricRange('1.17-pre1','1.16.x'),false);
  assert.equal(fabricRange('1.16.0-alpha.1','1.16.x'),true);
  assert.equal(fabricRange('1.2.3.4-pre','1.2.3.*'),true);
  assert.equal(fabricRange('1.2.4','1.2.3.*'),false);
  assert.equal(fabricRange('1.9.1','^1.2.3'),true);
  assert.equal(fabricRange('0.9.1','^0.2.3'),true);
  assert.equal(fabricRange('2.0-pre','^1.2.3'),false);
  assert.equal(fabricRange('1.2.3-pre.10','>1.2.3-pre.2'),true);
  assert.equal(fabricRange('1.2.3+a','1.2.3+b'),true);
  assert.equal(fabricRange('3.0',['>=1.2 <2','>=3.0 <4']),true);
  assert.equal(fabricRange('custom-version','=custom-version'),true);
  assert.equal(fabricRange('custom-version','>=2'),null);
  assert.equal(fabricRange('1.2.3','>=1.2.x'),null);
});

test('Fabric dependency checks consider all aliases and exclude children of client-only mods',()=>{
  const mods = [
    {file:'user.jar',meta:{id:'user',version:'1',depends:{alias:'^2.1',z:'1.2.x',library:'*'},recommends:{help:'*'}}},
    {file:'one.jar',meta:{id:'one',version:'1',provides:['alias']}},
    {file:'two.jar',meta:{id:'two',version:'2.1',provides:['alias']}},
    {file:'three.jar',meta:{id:'three',version:'unspecified',provides:['z']}},
    {file:'client.jar',meta:{id:'library',version:'1',parentClientOnly:true}},
  ];
  assert.deepEqual(checkMods(mods).map(({kind,dependency})=>[kind,dependency]),[
    ['dependency-unknown','z'],['potential-missing','library'],['recommended-missing','help'],
  ]);
});

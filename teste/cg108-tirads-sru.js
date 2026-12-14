// Testes sintéticos de classificarTIRADS (ACR TI-RADS 2017) e classificarCarotidaSRU (SRU 2003).
// Não é userscript: o Tampermonkey não instala este arquivo. Nenhum dado de paciente.
// Rodar: npm install --no-save jsdom && node --test teste/cg108-tirads-sru.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const origSI = global.setInterval;
global.setInterval = function (...a) { const t = origSI.apply(this, a); if (t && t.unref) t.unref(); return t; };
const origST = global.setTimeout;
global.setTimeout = function (...a) { const t = origST.apply(this, a); if (t && t.unref) t.unref(); return t; };

function loadJsdom() {
    const tentativas = ['jsdom', '/tmp/jsdom-dep/node_modules/jsdom'];
    for (const id of tentativas) {
        try { return require(id); } catch (e) { /* próxima */ }
    }
    throw new Error('Instale jsdom para estes testes: npm install --no-save jsdom');
}

const { JSDOM } = loadJsdom();
const SRC = fs.readFileSync(path.join(__dirname, '..', 'pacs-plus.user.js'), 'utf8');

function carregar(cfgSalva) {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
        url: 'https://pacs.ladi.org.br/exames',
        pretendToBeVisual: true,
        runScripts: 'outside-only'
    });
    const w = dom.window;
    if (cfgSalva) w.localStorage.setItem('pacsplus_cfg_v1', JSON.stringify(cfgSalva));
    w.__PP_TEST__ = { semTimers: true };
    w.eval(SRC);
    return w.__PP_TEST__.api;
}

const api = carregar();
const tipos = r => Array.from(r.divergencias, d => d.tipo);
const semReescrita = r => r.divergencias.every(d => !/trocar por|corrigir para|substituir por/i.test(d.msg));

function baseTir(over) {
    return api.classificarTIRADS(Object.assign({
        composicao: 'solida', ecogenicidade: 'hipo', forma: 'largo', margem: 'lisa', focos: ['nenhum']
    }, over));
}

test('versão 1.73.1 cita as duas regras', () => {
    assert.match(SRC, /@version\s+1\.73\.1/);
    assert.match(SRC, /classificarTIRADS/);
    assert.match(SRC, /classificarCarotidaSRU/);
    assert.match(SRC, /confTiradsSru/);
});

test('flag confTiradsSru nasce desligada', () => {
    assert.equal(api.cfg.master, true);
    assert.equal(api.cfg.blocks.confTiradsSru, false);
});

test('TI-RADS: pontos de fronteira TR1 a TR5', () => {
    const casos = [
        [{ composicao: 'cistica', ecogenicidade: 'anecoica' }, 0, 'TR1'],
        [{ composicao: 'mista', ecogenicidade: 'isoHiper' }, 2, 'TR2'],
        [{ composicao: 'mista', ecogenicidade: 'hipo' }, 3, 'TR3'],
        [{}, 4, 'TR4'],
        [{ margem: 'lobulada' }, 6, 'TR4'],
        [{ margem: 'lobulada', focos: ['macro'] }, 7, 'TR5'],
        [{ ecogenicidade: 'muitoHipo', forma: 'alto', margem: 'extratireoidiana', focos: ['macro', 'periferica', 'puntiforme'] }, 2 + 3 + 3 + 3 + 1 + 2 + 3, 'TR5']
    ];
    casos.forEach(([over, pts, cat]) => {
        const r = baseTir(over);
        assert.equal(r.pontos, pts, JSON.stringify(over));
        assert.equal(r.categoria, cat);
        assert.equal(r.fonte, 'ACR TI-RADS 2017');
    });
});

test('TI-RADS: não determinado e espongiforme seguem o White Paper', () => {
    const ind = api.classificarTIRADS({ composicao: 'indeterminada', ecogenicidade: 'indeterminada', forma: 'largo', margem: 'indeterminada', focos: ['nenhum'] });
    assert.equal(ind.pontos, 3);
    assert.equal(ind.categoria, 'TR3');
    const esp = api.classificarTIRADS({ composicao: 'espongiforme', ecogenicidade: 'hipo', forma: 'alto', margem: 'lobulada', focos: ['puntiforme'], diametroCm: 3 });
    assert.equal(esp.pontos, 0);
    assert.equal(esp.categoria, 'TR1');
    assert.equal(esp.conduta, 'nenhuma');
    assert.deepEqual(tipos(esp), ['espongiforme']);
});

test('TI-RADS: 1 ponto não recebe nível ACR', () => {
    const r = api.classificarTIRADS({ composicao: 'cistica', ecogenicidade: 'anecoica', forma: 'largo', margem: 'lisa', focos: ['macro'], categoriaCitada: 'TR5', condutaCitada: 'paaf', diametroCm: 3 });
    assert.equal(r.pontos, 1);
    assert.equal(r.categoria, null);
    assert.equal(r.indefinido, true);
    assert.equal(r.conduta, 'nenhuma');
    assert.ok(tipos(r).includes('categoria'));
    assert.ok(tipos(r).includes('conduta'));
});

test('TI-RADS: descritor ausente não é cobrado; só contradiz o que já não cabe', () => {
    const semComp = api.classificarTIRADS({ ecogenicidade: 'hipo', forma: 'alto', categoriaCitada: 'TR5', diametroCm: 3 });
    assert.equal(semComp.categoria, null);
    assert.deepEqual(tipos(semComp), []);
    const semEco = baseTir({ ecogenicidade: null, categoriaCitada: 'TR1' });
    assert.equal(semEco.pontos, null);
    assert.equal(semEco.pontosMin, 2);
    assert.equal(semEco.pontosMax, 5);
    assert.ok(tipos(semEco).includes('categoria'));
    const semEcoOk = baseTir({ ecogenicidade: null, categoriaCitada: 'TR4' });
    assert.deepEqual(tipos(semEcoOk), []);
    const semFocos = baseTir({ focos: null, categoriaCitada: 'TR3' });
    assert.equal(semFocos.pontosMin, 4);
    assert.equal(semFocos.pontosMax, 10);
    assert.ok(tipos(semFocos).includes('categoria'));
    const semFocosTr5 = baseTir({ focos: null, categoriaCitada: 'TR5' });
    assert.deepEqual(tipos(semFocosTr5), []);
});

test('TI-RADS: cortes de diâmetro TR3, TR4 e TR5', () => {
    const tr3 = { composicao: 'mista', ecogenicidade: 'hipo' };
    const tr4 = {};
    const tr5 = { margem: 'lobulada', focos: ['macro'] };
    const espera = (over, tam, conduta) => {
        const r = baseTir(Object.assign({ diametroCm: tam }, over));
        assert.equal(r.conduta, conduta, tam + ' ' + JSON.stringify(over));
    };
    espera(tr3, 1.49, 'nenhuma');
    espera(tr3, 1.5, 'seguimento');
    espera(tr3, 2.49, 'seguimento');
    espera(tr3, 2.5, 'paaf');
    espera(tr4, 0.99, 'nenhuma');
    espera(tr4, 1.0, 'seguimento');
    espera(tr4, 1.49, 'seguimento');
    espera(tr4, 1.5, 'paaf');
    espera(tr5, 0.49, 'nenhuma');
    espera(tr5, 0.5, 'seguimento');
    espera(tr5, 0.99, 'seguimento');
    espera(tr5, 1.0, 'paaf');
    assert.equal(baseTir(tr3).seguimentoAnos, '1, 3 e 5 anos');
    assert.equal(baseTir(tr4).seguimentoAnos, '1, 2, 3 e 5 anos');
    assert.equal(baseTir(tr5).seguimentoAnos, 'anual, até 5 anos');
    assert.equal(baseTir({ composicao: 'cistica', ecogenicidade: 'anecoica', diametroCm: 4 }).seguimentoAnos, null);
});

test('TI-RADS: conduta diverge só com diâmetro informado', () => {
    const certo = baseTir({ composicao: 'mista', ecogenicidade: 'hipo', diametroCm: 2.5, categoriaCitada: 'TR3', condutaCitada: 'paaf' });
    assert.deepEqual(tipos(certo), []);
    const curto = baseTir({ composicao: 'mista', ecogenicidade: 'hipo', diametroCm: 2.4, categoriaCitada: 'TR3', condutaCitada: 'paaf' });
    assert.deepEqual(tipos(curto), ['conduta']);
    const semTam = baseTir({ composicao: 'mista', ecogenicidade: 'hipo', categoriaCitada: 'TR3', condutaCitada: 'paaf' });
    assert.equal(semTam.conduta, null);
    assert.deepEqual(tipos(semTam), []);
    const tr5baixo = baseTir({ margem: 'lobulada', focos: ['macro'], diametroCm: 0.7, categoriaCitada: 'TR5', condutaCitada: 'paaf' });
    assert.equal(tr5baixo.conduta, 'seguimento');
    assert.deepEqual(tipos(tr5baixo), ['conduta']);
    assert.equal(semReescrita(tr5baixo), true);
});

test('SRU: VPS 125 e 230, razão 2 e 4, VDF 40 e 100', () => {
    const g = (over) => api.classificarCarotidaSRU(Object.assign({ placa: true }, over));
    assert.equal(g({ vps: 124.9, placa: false }).grau, 'normal');
    assert.equal(g({ vps: 124.9 }).grau, 'lt50');
    assert.equal(g({ vps: 125 }).grau, 's50_69');
    assert.equal(g({ vps: 230 }).grau, 's50_69');
    assert.equal(g({ vps: 230.1 }).grau, 'ge70');
    assert.equal(g({ vps: 180, razao: 1.99 }).checagem.razao.faixa, 'baixa');
    assert.equal(g({ vps: 180, razao: 1.99 }).checagem.razao.concorda, false);
    assert.equal(g({ vps: 180, razao: 2 }).checagem.razao.concorda, true);
    assert.equal(g({ vps: 180, razao: 4 }).checagem.razao.concorda, true);
    assert.equal(g({ vps: 180, razao: 4.01 }).checagem.razao.concorda, false);
    assert.equal(g({ vps: 180, razao: 4.01 }).grau, 's50_69');
    assert.equal(g({ vps: 100, vdf: 39 }).checagem.vdf.concorda, true);
    assert.equal(g({ vps: 180, vdf: 40 }).checagem.vdf.concorda, true);
    assert.equal(g({ vps: 180, vdf: 100 }).checagem.vdf.concorda, true);
    assert.equal(g({ vps: 180, vdf: 100.1 }).checagem.vdf.concorda, false);
    assert.equal(g({ vps: 250, razao: 4 }).grau, 'ge70');
    assert.equal(g({ vps: 250, razao: 4 }).checagem.razao.concorda, false);
    assert.equal(g({ vps: 180, vpsAcc: 90 }).checagem.razao.valor, 2);
    assert.equal(g({ vps: 180, vpsAcc: 90 }).checagem.razao.concorda, true);
    const incoer = g({ vps: 180, vpsAcc: 90, razao: 5 });
    assert.ok(tipos(incoer).includes('razao_incoerente'));
    assert.ok(tipos(incoer).includes('checagem'));
    assert.equal(g({ vps: 180 }).fonte, 'SRU 2003');
});

test('SRU: placa e estreitamento ausentes não são cobrados; explícitos mudam o grau', () => {
    const c = api.classificarCarotidaSRU;
    assert.equal(c({ vps: 100, placa: null, grauCitado: 'normal' }).grau, null);
    assert.deepEqual(tipos(c({ vps: 100, placa: null, grauCitado: 'normal' })), []);
    assert.deepEqual(tipos(c({ vps: 100, placa: null, grauCitado: 'lt50' })), []);
    assert.ok(tipos(c({ vps: 100, placa: null, grauCitado: 'ge70' })).includes('grau'));
    assert.ok(tipos(c({ vps: 124, placa: false, grauCitado: 'lt50' })).includes('grau'));
    assert.equal(c({ vps: 180, placa: null, grauCitado: 's50_69' }).grau, 's50_69');
    assert.deepEqual(tipos(c({ vps: 180, placa: null, grauCitado: 's50_69' })), []);
    assert.equal(c({ vps: 180, placa: false, grauCitado: 's50_69' }).grau, null);
    assert.ok(tipos(c({ vps: 180, placa: false, grauCitado: 's50_69' })).includes('grau_sem_placa'));
    assert.equal(c({ vps: 250, placa: true, estreitamento: null, grauCitado: 'ge70' }).grau, 'ge70');
    assert.deepEqual(tipos(c({ vps: 250, placa: true, estreitamento: null, grauCitado: 'ge70' })), []);
    assert.equal(c({ vps: 250, placa: true, estreitamento: false, grauCitado: 'ge70' }).grau, null);
    assert.ok(tipos(c({ vps: 250, placa: true, estreitamento: false, grauCitado: 'ge70' })).includes('grau'));
    assert.deepEqual(tipos(c({ grauCitado: 'ge70' })), []);
    assert.equal(semReescrita(c({ vps: 230, placa: true, grauCitado: 'ge70' })), true);
    assert.ok(tipos(c({ vps: 230, placa: true, grauCitado: 'ge70' })).includes('grau'));
});

test('SRU: suboclusão e oclusão não são reclassificadas pela velocidade', () => {
    const c = api.classificarCarotidaSRU;
    const sub = c({ suboclusao: true, vps: 80, vdf: 20, razao: 1.2, grauCitado: 'suboclusao' });
    assert.equal(sub.grau, 'suboclusao');
    assert.equal(sub.checagem.vdf, null);
    assert.equal(sub.checagem.razao, null);
    assert.deepEqual(tipos(sub), []);
    assert.ok(tipos(c({ suboclusao: true, vps: 80, grauCitado: 'ge70' })).includes('grau'));
    const ocl = c({ oclusao: true, grauCitado: 'oclusao' });
    assert.equal(ocl.grau, 'oclusao');
    assert.deepEqual(tipos(ocl), []);
    assert.ok(tipos(c({ oclusao: true, vps: 200, grauCitado: 'oclusao' })).includes('grau'));
});

function achados(exame, texto) {
    return api.regrasLaudo({ exame, texto, sexo: '', critico: false, idade: 50, tipo: 'US' });
}
function soNovas(exame, texto) {
    return Array.from(achados(exame, texto).filter(x => /^(tirads:|sru:)/.test(x.regra || '')));
}

const TIREOIDE_DIVERGE = 'Nódulo sólido, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 1,2 cm. ACR TI-RADS TR2.\nImpressão: nódulo TR2.';
const CAROTIDA_230 = 'Doppler de carótidas. Carótida interna: placa visível, VPS 230 cm/s, VDF 100 cm/s, razão ACI/ACC 4,0. Estenose ≥ 70%.\nImpressão: estenose ≥ 70%.';

test('com a flag desligada o laudo atual não ganha estas regras', () => {
    assert.equal(api.cfg.blocks.confTiradsSru, false);
    assert.deepEqual(soNovas('Ultrassonografia de tireoide', TIREOIDE_DIVERGE), []);
    assert.deepEqual(soNovas('Doppler de carótidas', CAROTIDA_230), []);
    const comXX = achados('Ultrassonografia de tireoide', 'Laudo sintético com campo XX vazio no meio da frase de teste.\n' + TIREOIDE_DIVERGE);
    assert.ok(comXX.some(x => x.regra === 'regra:campo_vazio'));
    assert.ok(comXX.every(x => !/^(tirads:|sru:)/.test(x.regra || '')));
});

test('com a flag ligada a regra aponta a divergência e não reescreve', () => {
    api.cfg.blocks.confTiradsSru = true;
    try {
        const tir = soNovas('Ultrassonografia de tireoide', TIREOIDE_DIVERGE);
        assert.ok(tir.some(x => x.regra === 'tirads:categoria'));
        tir.forEach(x => {
            assert.equal(Object.prototype.hasOwnProperty.call(x, 'fix'), false);
            assert.match(x.sugestao, /não altera o laudo/);
        });
        const ok230 = soNovas('Doppler de carótidas', CAROTIDA_230);
        assert.ok(ok230.some(x => x.regra === 'sru:grau'));
        assert.ok(ok230.every(x => x.regra !== 'sru:checagem'));
        ok230.forEach(x => assert.equal(Object.prototype.hasOwnProperty.call(x, 'fix'), false));
        const concorda = 'Doppler de carótidas. Carótida interna: placa visível, VPS 125 cm/s, VDF 40 cm/s, razão ACI/ACC 2,0. Estenose de 50 a 69%.\nImpressão: estenose de 50 a 69%.';
        assert.deepEqual(soNovas('Doppler de carótidas', concorda), []);
        const semVps = 'Doppler de carótidas. Carótida interna: placa visível. Estenose ≥ 70%.\nImpressão: estenose ≥ 70%.';
        assert.deepEqual(soNovas('Doppler de carótidas', semVps), []);
        const semDiam = 'Nódulo misto, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos. ACR TI-RADS TR3. PAAF indicada.\nImpressão: TR3, PAAF indicada.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', semDiam), []);
        const paafCerto = 'Nódulo misto, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 2,5 cm. ACR TI-RADS TR3. PAAF indicada.\nImpressão: TR3.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', paafCerto), []);
        const paafCedo = 'Nódulo misto, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 2,4 cm. ACR TI-RADS TR3. PAAF indicada.\nImpressão: TR3.';
        assert.ok(soNovas('Ultrassonografia de tireoide', paafCedo).some(x => x.regra === 'tirads:conduta'));
        const esp = 'Nódulo espongiforme, hipoecoico, mais alto que largo, focos puntiformes, medindo 2,0 cm. ACR TI-RADS TR1. Sem indicação de PAAF e sem seguimento.\nImpressão: TR1.';
        const espAch = soNovas('Ultrassonografia de tireoide', esp);
        assert.ok(espAch.some(x => x.regra === 'tirads:espongiforme' && x.gravidade === 'atencao'));
        assert.ok(espAch.every(x => x.regra !== 'tirads:categoria'));
        const espErr = 'Nódulo espongiforme, hipoecoico, mais alto que largo, focos puntiformes, medindo 2,0 cm. ACR TI-RADS TR5.\nImpressão: TR5.';
        assert.ok(soNovas('Ultrassonografia de tireoide', espErr).some(x => x.regra === 'tirads:categoria'));
        const chec = 'Doppler de carótidas. Carótida interna: placa visível, VPS 180 cm/s, razão ACI/ACC 4,5. Estenose de 50 a 69%.\nImpressão: estenose de 50 a 69%.';
        const ch = soNovas('Doppler de carótidas', chec);
        assert.ok(ch.some(x => x.regra === 'sru:checagem' && x.gravidade === 'atencao'));
        assert.ok(ch.every(x => x.regra !== 'sru:grau'));
        const semPlaca = 'Doppler de carótidas. Carótida interna: sem placa, VPS 124 cm/s, VDF 39 cm/s, razão ACI/ACC 1,9. Estenose < 50%.\nImpressão: estenose < 50%.';
        assert.ok(soNovas('Doppler de carótidas', semPlaca).some(x => x.regra === 'sru:grau'));
        const filiforme = 'Doppler de carótidas. Carótida interna: luz filiforme ao Doppler colorido, VPS 80 cm/s. Estenose ≥ 70%.\nImpressão: estenose ≥ 70%.';
        assert.ok(soNovas('Doppler de carótidas', filiforme).some(x => x.regra === 'sru:grau'));
        const dois = 'Doppler de carótidas.\nCarótida interna direita: placa visível, VPS 230 cm/s. Estenose de 50 a 69% à direita.\nCarótida interna esquerda: sem placa, VPS 100 cm/s.\nImpressão: direita 50 a 69%. Esquerda sem estenose.';
        assert.deepEqual(soNovas('Doppler de carótidas', dois), []);
        const pred = 'Nódulo predominantemente sólido, isoecoico, mais largo que alto, margens lisas, sem focos ecogênicos. ACR TI-RADS TR2.\nImpressão: TR2.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', pred), []);
        const quase = 'Nódulo quase totalmente sólido, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos. ACR TI-RADS TR4.\nImpressão: TR4.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', quase), []);
    } finally {
        api.cfg.blocks.confTiradsSru = false;
    }
});

test('desligar a flag de novo tira a conferência', () => {
    assert.equal(api.cfg.blocks.confTiradsSru, false);
    assert.deepEqual(soNovas('Ultrassonografia de tireoide', TIREOIDE_DIVERGE), []);
});

test('ajustes 1 a 5: negação não vira achado grave', () => {
    api.cfg.blocks.confTiradsSru = true;
    try {
        const base = (miolo) => `Nódulo ${miolo} ACR TI-RADS TR4.\nImpressão: TR4.`;
        const nada = (miolo) => assert.deepEqual(soNovas('Ultrassonografia de tireoide', base(miolo)), [], miolo);
        nada('sólido, hipoecoico, não mais alto que largo, margens lisas, sem focos ecogênicos, medindo 1,2 cm.');
        nada('sólido, hipoecoico, não é mais alto que largo, margens lisas, sem focos ecogênicos, medindo 1,2 cm.');
        nada('sólido, hipoecoico, mais largo que alto, sem extensão extratireoidiana, margens lisas, sem focos ecogênicos, medindo 1,2 cm.');
        nada('sólido, hipoecoico, mais largo que alto, margens lisas, sem microcalcificações, medindo 1,2 cm.');
        nada('sólido, hipoecoico, mais largo que alto, margens lisas, sem macrocalcificações, medindo 1,2 cm.');
        nada('sólido, hipoecoico, mais largo que alto, margens lisas, sem calcificações periféricas, medindo 1,2 cm.');
        nada('não espongiforme, sólido, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 1,2 cm.');
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', 'Nódulo sólido, não hipoecoico, isoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 1,2 cm. ACR TI-RADS TR3.\nImpressão: TR3.'), []);
        const tr1 = 'Nódulo cístico, anecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 2,0 cm. ACR TI-RADS TR1. PAAF não está indicada. Sem necessidade de seguimento.\nImpressão: TR1.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', tr1), []);
        const dispensa = 'Nódulo cístico, anecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 2,0 cm. ACR TI-RADS TR1. Não há necessidade de PAAF. Dispensa seguimento.\nImpressão: TR1.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', dispensa), []);
        const conduta = soNovas('Ultrassonografia de tireoide', 'Nódulo misto, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 2,4 cm. ACR TI-RADS TR3. PAAF indicada.\nImpressão: TR3.');
        assert.ok(conduta.some(x => x.regra === 'tirads:conduta' && x.gravidade === 'atencao'));
        assert.ok(conduta.every(x => x.gravidade !== 'grave'));
    } finally {
        api.cfg.blocks.confTiradsSru = false;
    }
});

test('ajuste 3: negação na carótida não vira oclusão nem placa', () => {
    api.cfg.blocks.confTiradsSru = true;
    try {
        const semOcl = 'Doppler de carótidas. Carótida interna: placa visível, sem oclusão, VPS 180 cm/s. Estenose de 50 a 69%.\nImpressão: estenose de 50 a 69%.';
        assert.deepEqual(soNovas('Doppler de carótidas', semOcl), []);
        const semSinais = 'Doppler de carótidas. Carótida interna: placa visível, sem sinais de oclusão e sem sinais de suboclusão, VPS 180 cm/s. Estenose de 50 a 69%.\nImpressão: estenose de 50 a 69%.';
        assert.deepEqual(soNovas('Doppler de carótidas', semSinais), []);
        const semPlaca = 'Doppler de carótidas. Carótida interna: não há placas, VPS 100 cm/s. Sem estenose.\nImpressão: sem estenose.';
        assert.deepEqual(soNovas('Doppler de carótidas', semPlaca), []);
        const naoObs = 'Doppler de carótidas. Carótida interna: não foram observadas placas, VPS 100 cm/s. Sem estenose.\nImpressão: sem estenose.';
        assert.deepEqual(soNovas('Doppler de carótidas', naoObs), []);
    } finally {
        api.cfg.blocks.confTiradsSru = false;
    }
});

test('ajuste 4: um nódulo não herda a medida do lobo', () => {
    api.cfg.blocks.confTiradsSru = true;
    try {
        const laudo = 'Ultrassonografia da tireoide. Lobo direito medindo 5,0 x 2,0 x 1,8 cm e lobo esquerdo medindo 4,8 x 1,6 x 1,5 cm. Parênquima homogêneo, ecogenicidade habitual, contornos regulares. Nódulo sólido, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 1,2 cm. ACR TI-RADS TR4. Seguimento.\nImpressão: nódulo TR4, seguimento.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', laudo), []);
        const mm = 'Ultrassonografia da tireoide. Lobo direito medindo 50 x 20 x 18 mm. Nódulo sólido, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 12 mm. ACR TI-RADS TR4. Seguimento.\nImpressão: TR4.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', mm), []);
    } finally {
        api.cfg.blocks.confTiradsSru = false;
    }
});

test('ajustes 6, 8 e 13: misto, EU-TIRADS e halo', () => {
    api.cfg.blocks.confTiradsSru = true;
    try {
        const areas = 'Nódulo sólido com áreas císticas, isoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 1,2 cm. ACR TI-RADS TR2.\nImpressão: TR2.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', areas), []);
        const comp = 'Nódulo cístico com componente sólido, isoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 1,2 cm. ACR TI-RADS TR2.\nImpressão: TR2.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', comp), []);
        const eu = 'Nódulo sólido, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 1,2 cm. EU-TIRADS 2.\nImpressão: EU-TIRADS 2.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', eu), []);
        const kwak = 'Nódulo sólido, hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 1,2 cm. K-TIRADS 4.\nImpressão: Kwak TI-RADS 3.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', kwak), []);
        const halo = 'Nódulo sólido, isoecoico, com halo hipoecoico, mais largo que alto, margens lisas, sem focos ecogênicos, medindo 1,2 cm. ACR TI-RADS TR3.\nImpressão: TR3.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', halo), []);
    } finally {
        api.cfg.blocks.confTiradsSru = false;
    }
});

test('ajustes 7 e 10: lados da carótida e sem placa em atenção', () => {
    api.cfg.blocks.confTiradsSru = true;
    try {
        const lados = 'Doppler de carótidas. À direita, ACI com placa visível, VPS 180 cm/s. Estenose de 50 a 69% à direita. À esquerda, ACI sem placa, VPS 90 cm/s. Sem estenose à esquerda.\nImpressão: direita 50 a 69%. Esquerda sem estenose.';
        assert.deepEqual(soNovas('Doppler de carótidas', lados), []);
        const misturado = 'Doppler de carótidas. Direita com VPS 180 cm/s e placa, esquerda com VPS 90 cm/s sem placa. Estenose de 50 a 69%.\nImpressão: estenose de 50 a 69%.';
        assert.deepEqual(soNovas('Doppler de carótidas', misturado), []);
        const acc = 'Doppler de carótidas. ACC: VPS 90 cm/s. Carótida interna: placa visível, VPS 180 cm/s, VDF 50 cm/s, razão ACI/ACC 2,0. Estenose de 50 a 69%.\nImpressão: estenose de 50 a 69%.';
        assert.deepEqual(soNovas('Doppler de carótidas', acc), []);
        const semPlaca = soNovas('Doppler de carótidas', 'Doppler de carótidas. Carótida interna: sem placa, VPS 180 cm/s. Estenose de 50 a 69%.\nImpressão: estenose de 50 a 69%.');
        assert.ok(semPlaca.some(x => x.regra === 'sru:grau' && x.gravidade === 'atencao'));
        assert.ok(semPlaca.every(x => x.gravidade !== 'grave'));
    } finally {
        api.cfg.blocks.confTiradsSru = false;
    }
});

test('ajuste 12: cauda de cometa ambígua não fecha os pontos', () => {
    api.cfg.blocks.confTiradsSru = true;
    try {
        const amb = 'Nódulo sólido, hipoecoico, mais largo que alto, margens lisas, com cauda de cometa, medindo 1,2 cm. ACR TI-RADS TR5.\nImpressão: TR5.';
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', amb), []);
        const grande = soNovas('Ultrassonografia de tireoide', 'Nódulo sólido, hipoecoico, mais largo que alto, margens lisas, cauda de cometa grande, medindo 1,2 cm. ACR TI-RADS TR5.\nImpressão: TR5.');
        assert.ok(grande.some(x => x.regra === 'tirads:categoria' && x.gravidade === 'grave'));
    } finally {
        api.cfg.blocks.confTiradsSru = false;
    }
});

test('ajuste 14: categorias na tela e configuração salva sem a chave nova', () => {
    const cls = api.motivosDe({ categoria: 'classificacao', regra: 'tirads:categoria', fontes: ['regra'] });
    const med = api.motivosDe({ categoria: 'medidas', regra: 'sru:grau', fontes: ['regra'] });
    assert.ok(cls.includes('classificação está correta'));
    assert.ok(med.includes('medida é de outra estrutura'));
    const antigo = carregar({ master: true, blocks: { historico: false, revisaoIA: true } });
    assert.equal(antigo.cfg.blocks.confTiradsSru, false);
    assert.equal(antigo.cfg.blocks.historico, false);
    assert.equal(antigo.cfg.blocks.revisaoIA, true);
    assert.equal(antigo.cfg.master, true);
});

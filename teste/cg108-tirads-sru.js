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

function carregar() {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
        url: 'https://pacs.ladi.org.br/exames',
        pretendToBeVisual: true,
        runScripts: 'outside-only'
    });
    const w = dom.window;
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

test('versão 1.73.0 cita as duas regras', () => {
    assert.match(SRC, /@version\s+1\.73\.0/);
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
    assert.deepEqual(tipos(esp), []);
});

test('TI-RADS: 1 ponto não recebe nível ACR', () => {
    const r = api.classificarTIRADS({ composicao: 'mista', ecogenicidade: 'anecoica', forma: 'largo', margem: 'lisa', focos: ['nenhum'], categoriaCitada: 'TR5', condutaCitada: 'paaf', diametroCm: 3 });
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
    assert.ok(tipos(c({ vps: 180, placa: false, grauCitado: 's50_69' })).includes('grau'));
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
        assert.deepEqual(soNovas('Ultrassonografia de tireoide', esp), []);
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

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { PERMISSIONS } from '../../SERVER/SYSTEM/config/permissions.js';

const client = resolve('CLIENT/SYSTEM');
const require = createRequire(resolve(client,'package.json'));
const {createServer} = await import(pathToFileURL(require.resolve('vite')).href);
process.env.VITE_API_URL = '/phase3-api';
const roles = ['operations_head','operations_staff','auditor','super_admin','system_admin'];
const statuses = ['pending_head_review','returned_for_correction','pending_auditor_review','correction_required','correction_required'];
const counts = {high:2,normal:1,low:0};
const actions = [{key:'listing.documents.update',label:'Update Listing Documents'}];
const writes = [];
const requests = [];
const records = new Map();
const events = [];
const approval = {protected_change_request_id:6,request_number:'APR-00000006',priority:'high',automatic_priority:'normal',
  status:'pending',entity_label:'Protected payment',entity_type:'lot_project_payment',action_key:'payment.edit',
  action_label:'Payment correction',requested_by_name:'QA Staff',reason:'Review supporting evidence.',
  request_payload_json:{action:'edit',actorId:2,reason:'Review supporting evidence.',proposed:{amount:'4680.00',method:'bank_transfer',referenceId:'QA_0001'}}};
const oldRelease = {listingId:60064,unitId:'LA-1806',commissionId:120001,releaseId:120004,receiptId:null,
  releaseStage:'4th Release',releasedByUserId:null,actualReleaseDate:null,status:'Eligible'};
const priorityHistory = [{protected_change_priority_event_id:12,actor_role:'operations_head',actor_name:'QA Head',
  previous_priority:'normal',new_priority:'high',reason:'Review supporting evidence.',created_at:'2026-12-03T01:00:00Z'}];
const getPriorityActions = (role, priority) => role==='operations_head' ? (priority==='normal' ? ['high'] : [])
  : role==='auditor' ? (priority==='normal' ? ['low','high'] : ['low','normal'])
  : role==='super_admin' && priority==='high' ? ['low','normal'] : [];

for(const [index,role] of roles.entries()) {
  records.set(role,{
    operational_review_id:1,review_number:'REV-00000001',priority:role==='operations_head'?'normal':'high',
    automatic_priority:'normal',department:'operations',action_key:actions[0].key,action_label:actions[0].label,
    status:statuses[index],entity_type:'lot_project_listing',entity_label:'QA listing record',initiated_by_user_id:2,
    before_snapshot_json:{unitCode:'QA-A'},after_snapshot_json:{unitCode:'QA-B'},created_at:'2026-12-02T01:00:00Z',
    case_number:'CASE-00000003',case_severity:'low',
  });
}
const server = await createServer({
  root:client,server:{host:'127.0.0.1',port:5198,strictPort:true},
  plugins:[{name:'phase3-fixtures',configureServer(server) {
    server.middlewares.use((req,res,next)=>{
      const url = new URL(req.url,'http://127.0.0.1');
      if(!url.pathname.startsWith('/phase3-api/')) return next();
      const path = url.pathname.slice('/phase3-api'.length);
      const role = req.headers['x-qa-role'];
      const record = records.get(role);
      const respond = body => {
        res.setHeader('Content-Type','application/json');
        res.end(JSON.stringify(body));
      };
      const page = Number(url.searchParams.get('page')||1);
      const priority = url.searchParams.get('priority');
      requests.push({role,path,query:Object.fromEntries(url.searchParams)});
      if(path==='/user/me') return respond({user:{id:role==='operations_staff'?2:5,role,first_name:'QA',last_name:'User',permissions:Object.values(PERMISSIONS)}});
      if(path==='/health') return respond({status:'success'});
      if(path.endsWith('/priority-history')) return respond({data:priorityHistory,pagination:{total:1}});
      if(path==='/workflow/reviews' || path==='/workflow/protected-changes') {
        const row = path.endsWith('protected-changes') ? {...approval,priorityActions:getPriorityActions(role,approval.priority)} : record;
        const total = priority ? counts[priority] : 3;
        return respond({data:total && row ? [row] : [],priorityCounts:counts,actionOptions:actions,pagination:{page,total}});
      }
      if(path==='/workflow/reviews/1') return respond({data:{...record,events,viewer:{canAct:true,priorityActions:getPriorityActions(role,record.priority)},
        correctionAssignees:[{id:12,role:'system_admin',name:'QA Admin'}]}});
      if(path==='/workflow/reviews/2') return respond({data:{...record,operational_review_id:2,review_number:'REV-00330032',
        entity_type:'lot_project_commission',department:'accounting',action_key:'commission.release',action_label:'Commission release',
        entity_label:'LA-1806 — 4th Release',viewer:{canAct:true},
        before_snapshot_json:oldRelease,
        after_snapshot_json:{...oldRelease,status:'Released',receiptId:60013,releasedByUserId:19,actualReleaseDate:'2026-11-24'},
        lookups:{user:{19:'QA Accountant'},listing:{60064:'Current unit code'}},
        commissionReleaseAuditEvidence:{actualReleaseAmount:4680,receiptReference:'CASH-REF-60013',paymentMethod:'cash'},
      }});
      if(path==='/workflow/reviews/1/priority' && req.method==='PATCH') {
        let raw = '';
        req.on('data',chunk=>{raw+=chunk});
        req.on('end',()=>{
          const body = JSON.parse(raw);
          writes.push(body);
          record.priority=body.priority;
          events.push({operational_review_event_id:1,event_type:'priority_changed',actor_name:'QA Head',
            message:body.reason,metadata_json:{previousPriority:body.expectedPriority,priority:body.priority}});
          respond({data:{priority:body.priority}});
        });
        return;
      }
      return respond({data:{},pagination:{total:0}});
    });
  }}],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const base = 'http://127.0.0.1:5198';
  for(const role of roles) {
    const context = await browser.newContext({viewport:{width:1440,height:950},extraHTTPHeaders:{'x-qa-role':role}});
    await context.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    const root = `${base}/portal/${role}/review-center`;
    await page.goto(root);
    const priorityButtons = page.getByRole('group',{name:'Filter by priority'});
    await priorityButtons.getByRole('button',{name:'HIGH 2'}).click();
    await page.getByRole('row').filter({hasText:'REV-00000001'}).waitFor();
    assert.ok(requests.some(request=>request.role===role && request.path==='/workflow/reviews' && request.query.priority==='high' && request.query.page==='1'));

    if(role==='operations_head') {
      const from = page.getByLabel('Submitted from (PHT)',{exact:true});
      const through = page.getByLabel('Submitted through (PHT)',{exact:true});
      const dateButton = page.getByRole('button',{name:'Filter by date',exact:true});
      assert.equal(await dateButton.getAttribute('aria-expanded'),'false');
      assert.equal(await from.isVisible(),false);
      await page.getByText('More filters',{exact:true}).click();
      assert.equal(await through.isVisible(),false);
      await dateButton.click();
      assert.equal(await dateButton.getAttribute('aria-expanded'),'true');
      assert.equal(await from.isVisible(),true);
      assert.equal(await through.isVisible(),true);
      await from.fill('2026-12-01');
      await Promise.all([
        page.waitForResponse(response=>response.url().includes('dateFrom=2026-12-01') && response.url().includes('dateTo=2026-12-09')),
        through.fill('2026-12-09'),
      ]);
      await dateButton.click();
      assert.equal(await from.isVisible(),false);
      assert.equal(await through.isVisible(),false);
      await page.getByText('Date filter active',{exact:true}).waitFor();
      await dateButton.click();
      assert.equal(await from.inputValue(),'2026-12-01');
      await page.getByLabel('Action',{exact:true}).selectOption(actions[0].key);
      await Promise.all([
        page.waitForResponse(response=>response.url().includes('actionKey=listing.documents.update') && response.url().includes('project=Bailen')),
        page.getByLabel('Project name or ID').fill('Bailen'),
      ]);
      await page.getByRole('button',{name:'Clear filters'}).click();
      await page.getByRole('button',{name:'View review REV-00000001'}).click();
      await page.getByRole('button',{name:'Confirm & Submit to Auditor',exact:true}).waitFor();
      await page.getByRole('button',{name:'Return for Correction',exact:true}).waitFor();
      await page.getByRole('button',{name:'Change priority',exact:true}).click();
      const dialog = page.getByRole('dialog',{name:'Change priority'});
      await dialog.getByLabel('New priority').selectOption('high');
      assert.equal(await dialog.getByRole('button',{name:'Save priority'}).isDisabled(),true);
      await dialog.getByLabel('Reason',{exact:true}).fill('  Contact the reviewer today.  ');
      await dialog.getByRole('button',{name:'Save priority'}).click();
      await dialog.waitFor({state:'hidden'});
      assert.deepEqual(writes,[{priority:'high',expectedPriority:'normal',reason:'Contact the reviewer today.'}]);
      await page.getByRole('button',{name:'View Review History'}).click();
      await page.getByRole('dialog',{name:'Review History'}).getByText('NORMAL → HIGH').waitFor();
      await page.goto(root);
      await page.getByRole('button',{name:'Pre-Approval Requests (APR)',exact:true}).click();
      await page.getByRole('button',{name:'Inspect',exact:true}).click();
      const proposal = page.getByRole('region',{name:'Approval Proposal'});
      await proposal.getByRole('heading',{name:/Proposed Values/}).waitFor();
      await proposal.getByText('₱4,680.00',{exact:true}).waitFor();
      await proposal.getByText('Bank Transfer',{exact:true}).waitFor();
      await proposal.getByText('QA_0001',{exact:true}).waitFor();
      assert.equal(await proposal.getByRole('heading',{name:/Saved Before/}).count(),0);
      assert.equal(await proposal.getByText('Actor ID',{exact:true}).count(),0);
    } else if(role==='operations_staff') {
      await page.getByRole('button',{name:'My APR Requests',exact:true}).click();
      const from = page.getByLabel('Submitted from (PHT)',{exact:true});
      assert.equal(await from.isVisible(),false);
      await page.getByRole('button',{name:'Filter by date',exact:true}).click();
      await Promise.all([
        page.waitForResponse(response=>response.url().includes('/workflow/protected-changes?') && response.url().includes('dateFrom=2026-12-01')),
        from.fill('2026-12-01'),
      ]);
      await page.getByRole('row').filter({hasText:approval.request_number}).getByRole('button',{name:'Priority history'}).click();
      await page.getByRole('dialog',{name:'Priority history'}).getByText('NORMAL → HIGH').waitFor();
      assert.equal(await page.getByRole('button',{name:'Change priority',exact:true}).count(),0);
    } else if(role==='auditor') {
      await page.getByRole('button',{name:'Audit Cases',exact:true}).click();
      await page.getByRole('columnheader',{name:'Audit Case severity'}).waitFor();
      await page.getByText('Low',{exact:true}).last().waitFor();
      await page.getByRole('button',{name:'APR Priorities',exact:true}).click();
      await page.getByRole('button',{name:'Change priority',exact:true}).click();
      const dialog = page.getByRole('dialog',{name:'Change priority'});
      await dialog.getByRole('option',{name:'NORMAL',exact:true}).waitFor({state:'attached'});
      assert.equal(await page.getByRole('button',{name:'Inspect',exact:true}).count(),0);
      await page.goto(root+'/reviews/1');
      await page.getByRole('button',{name:'Report Issue',exact:true}).click();
      const finding = page.getByRole('dialog',{name:'Report Issue'});
      await finding.getByLabel('Finding',{exact:true}).fill('Verify the supporting evidence.');
      assert.equal(await finding.getByRole('button',{name:'Report Issue',exact:true}).isDisabled(),true);
      await finding.getByLabel('Audit Case severity').selectOption('low');
      assert.equal(await finding.getByRole('button',{name:'Report Issue',exact:true}).isEnabled(),true);
      await page.goto(root+'/reviews/2');
      const comparison = page.getByRole('region',{name:'Before and After'});
      const releaseActor = comparison.getByRole('row').filter({hasText:'Released By'});
      await releaseActor.getByText('QA Accountant',{exact:true}).waitFor();
      assert.equal(await releaseActor.getByText('Released By User ID',{exact:true}).count(),0);
      await comparison.getByText('ID #60013',{exact:true}).waitFor();
      assert.equal(await comparison.getByText('₱4,680.00',{exact:true}).count(),0);
      await page.getByText('₱4,680.00',{exact:true}).waitFor();
      await comparison.getByRole('button',{name:'Full Form Comparison'}).click();
      assert.equal(await comparison.getByText('Released By',{exact:true}).count(),2);
      assert.equal(await comparison.getByText('Current unit code',{exact:true}).count(),0);
    } else if(role==='super_admin') {
      await page.getByRole('button',{name:'APR Priorities',exact:true}).click();
      await page.getByRole('button',{name:'Change priority',exact:true}).click();
      const dialog = page.getByRole('dialog',{name:'Change priority'});
      await dialog.getByRole('option',{name:'LOW',exact:true}).waitFor({state:'attached'});
    } else {
      assert.equal(await page.getByRole('button',{name:'APR Priorities',exact:true}).count(),0);
      await page.getByRole('button',{name:'View review REV-00000001'}).click();
      await page.getByText('Review priority',{exact:false}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Change priority',exact:true}).count(),0);
    }
    assert.deepEqual(errors,[],role);
    await context.close();
    console.log(`Phase 3 browser controls passed for ${role}.`);
  }
} finally {
  await browser?.close();
  await server.close();
}

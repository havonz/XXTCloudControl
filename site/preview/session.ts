import type { ShowcaseCopy } from '../src/showcaseCopy';
import { DemoFiles, decodeBlob, encodeBlob, pathKey } from './files';
import { screenFor } from './screen';

export interface PreviewData {
  locale: string;
  version: string;
  copy: ShowcaseCopy;
}
type Fields = Record<string, any>;
type Device = {
  udid: string;
  deviceSession: number;
  system: Fields;
  app: Fields;
  script: Fields;
  cloudControl: Fields;
  files: DemoFiles;
  logs: string[];
  runtime: Fields;
  variables: Map<string, unknown>;
};
const xxtVersion = '1.3.8-20261129001129';
const installations = [
  { pkgtype: 'rootful', sysversion: '14.8.1' },
  { pkgtype: 'rootless', sysversion: '15.8.3' },
  { pkgtype: 'roothide', sysversion: '16.5.1' },
  { pkgtype: 'trollstore', sysversion: '16.6.1' },
] as const;
const ok = { success: true };

export class DemoSession {
  private devices = new Map<string, Device>();
  private server = new DemoFiles();
  private groups: {
    id: string;
    name: string;
    deviceIds: string[];
    sortOrder: number;
    scriptPath?: string;
  }[] = [];
  private overrides = new Map<string, Fields>();
  private settings: Fields = {
    groupMultiSelect: false,
    groupSortLocked: true,
    groupExclusiveDevices: false,
  };
  private token = 'preview-local-session';
  private nextId = 1;
  private subscriptions = new Set<string>();

  constructor(
    private data: PreviewData,
    private emit: (message: Fields) => void,
  ) {
    const { copy } = data;
    const form = copy.scriptForm;
    const scriptSource = new Blob(['sys.toast("XXTouch")\n']);
    const [mainScript, patrolName, collectorName] = copy.scriptNames;
    const patrolScript = patrolName + '.xpp';
    const collectorScript = collectorName + '.lua';
    this.settings.selectedScript = mainScript;
    for (const [name, root] of [
      [mainScript, pathKey('scripts', mainScript, 'lua/scripts')],
      [patrolName, pathKey('scripts', patrolScript)],
    ]) {
      this.server.write(root + '/main.lua', scriptSource);
      const main = {
        ScriptInfo: { Name: name, Version: '1.0', Developer: 'XXTouch' },
        UI: [
          { type: 'Label', caption: form.section },
          { type: 'Edit', caption: form.interval, text: '5' },
          { type: 'CheckBoxGroup', caption: form.autoRetry, item: [form.enabled], select: [1] },
          { type: 'RadioGroup', caption: form.mode, item: [form.fast, form.safe], select: 2 },
        ],
        Config: {},
      };
      this.server.write(root + '/main.json', new Blob([JSON.stringify(main, null, 2)], { type: 'application/json' }));
    }
    this.server.write('scripts/' + collectorScript, scriptSource);
    this.server.write('files/notes.txt', new Blob([copy.sample + '\n']));
    const scripts = this.server.selectableScripts();
    for (let number = 1; number <= 100; number++) {
      const serial = String(number).padStart(3, '0');
      const id = 'demo-' + serial;
      const { pkgtype, sysversion } = installations[Math.floor(Math.random() * installations.length)];
      const batteryPercent = 40 + Math.floor(Math.random() * 61);
      const running = number % 3 !== 0;
      const status = running ? copy.logRunning : copy.logIdle;
      const logs = [copy.logBattery.replace('{percent}', String(batteryPercent)) + '\n', status + '\n'];
      const device: Device = {
        udid: id,
        deviceSession: number,
        system: {
          udid: id,
          name: 'iPhone-' + serial,
          devtype: 'iPhone',
          os: 'ios',
          ip: '192.0.2.' + number,
          version: sysversion,
          battery: batteryPercent / 100,
          port: 46952,
          scrw: 640,
          scrh: 1200,
          message: copy.packageLabels[pkgtype] + ' · XXT ' + xxtVersion,
          log: status,
        },
        app: { version: xxtVersion, pkgtype },
        script: { select: 'main.lua', running, paused: false },
        cloudControl: { features: { globalHardwareKeyboard: true } },
        files: new DemoFiles(),
        logs,
        variables: new Map(),
        runtime: {
          ok: true,
          ready: true,
          revision: 1,
          profile_generation: 2,
          deviceid: id,
          document_path: '/var/mobile/Media/1ferver',
          configuration_path: '/var/mobile/Media/1ferver',
          active: { port: 46952, udp_port: 46953, webdav_port: 0, log_port: 0 },
        },
      };
      for (const script of scripts) {
        this.copyScript(script.source, device, script.target, script.directory);
      }
      device.files.write('log/session.txt', new Blob(logs));
      device.files.write('res', null);
      this.devices.set(id, device);
    }
    const ids = [...this.devices.keys()];
    const [primaryGroup, testGroup, standbyGroup] = copy.groupNames;
    this.groups = [
      {
        id: 'group-a',
        name: primaryGroup,
        deviceIds: ids.slice(0, 50),
        sortOrder: 0,
        scriptPath: mainScript,
      },
      {
        id: 'group-b',
        name: testGroup,
        deviceIds: ids.slice(50, 80),
        sortOrder: 1,
        scriptPath: patrolScript,
      },
      { id: 'group-c', name: standbyGroup, deviceIds: ids.slice(80), sortOrder: 2, scriptPath: '' },
    ];
    this.server.write(
      'reports/checkin.csv',
      new Blob([
        'device,result\n',
        ...Array.from(this.devices.values(), (device) => device.system.name + ',OK\n'),
      ]),
    );
  }

  private device(id: string) {
    const device = this.devices.get(id);
    if (!device) throw Error('ENOENT');
    return device;
  }
  private snapshot(device: Device) {
    const { udid, deviceSession, system, app, script, cloudControl } = device;
    return { udid, deviceSession, system, app, script, cloudControl };
  }
  private update(device: Device) {
    this.emit({ type: 'app/state', body: this.snapshot(device) });
  }
  private log(device: Device, message: string) {
    const line = new Date().toLocaleTimeString(this.data.locale) + '  ' + message;
    device.system.log = line;
    device.logs.push(line + '\n');
    if (device.logs.length > 100) device.logs.shift();
    if (this.subscriptions.has(device.udid))
      this.emit({ type: 'system/log/push', udid: device.udid, body: { chunk: line + '\n' } });
    this.update(device);
  }

  async http(request: Request) {
    const url = new URL(request.url),
      query = url.searchParams;
    const path = url.pathname.replace(/^\/api\//, '');
    const method = request.method;
    const body: Fields =
      request.headers.get('content-type')?.includes('application/json') &&
      !['GET', 'HEAD'].includes(method)
        ? await request.json()
        : {};
    const json = (value: unknown) => Response.json(value);
    if (path === 'config' || path === 'control/info')
      return json({
        version: this.data.version,
        time: Math.floor(Date.now() / 1000),
        ui: { isLocal: false },
      });
    if (path === 'app-settings') {
      if (method === 'POST') {
        if (body.groupExclusiveDevices === true) {
          const conflicts = this.groupExclusiveConflicts();
          if (conflicts.length > 0) {
            return Response.json(
              {
                error: 'Some devices belong to multiple groups',
                errorCode: 'error.group.exclusive_conflict',
                code: 'group_exclusive_conflict',
                enabled: false,
                conflicts,
              },
              { status: 409 },
            );
          }
        }
        Object.assign(this.settings, body);
      }
      return json(this.settings);
    }
    if (path === 'groups') {
      if (method === 'POST')
        this.groups.push({
          id: 'group-' + this.nextId++,
          name: body.name,
          deviceIds: [],
          sortOrder: this.groups.length,
        });
      return json({ success: true, groups: this.groups });
    }
    if (path === 'groups/exclusive') {
      if (method === 'GET') {
        return json({
          enabled: !!this.settings.groupExclusiveDevices,
          conflicts: this.groupExclusiveConflicts(),
        });
      }
      if (method === 'PUT') {
        if (typeof body.enabled !== 'boolean') {
          return Response.json({ error: 'Invalid request body' }, { status: 400 });
        }
        if (!body.enabled) {
          this.settings.groupExclusiveDevices = false;
          return json({ success: true, enabled: false, conflicts: [] });
        }
        const resolutions = Array.isArray(body.resolutions) ? body.resolutions : [];
        const working = this.groups.map((g) => ({ ...g, deviceIds: [...g.deviceIds] }));
        if (resolutions.length > 0) {
          const byDevice = new Map<string, string>();
          for (const item of resolutions) {
            if (!item || typeof item.deviceId !== 'string') continue;
            byDevice.set(item.deviceId, typeof item.keepGroupId === 'string' ? item.keepGroupId.trim() : '');
          }
          for (const [deviceId, keepGroupId] of byDevice) {
            if (keepGroupId && !working.some((g) => g.id === keepGroupId && g.deviceIds.includes(deviceId))) {
              return Response.json({ error: 'Invalid group conflict resolution' }, { status: 400 });
            }
          }
          for (const group of working) {
            group.deviceIds = group.deviceIds.filter((deviceId) => {
              if (!byDevice.has(deviceId)) return true;
              const keepGroupId = byDevice.get(deviceId) || '';
              return keepGroupId !== '' && keepGroupId === group.id;
            });
          }
        }
        const remaining = this.groupExclusiveConflicts(working);
        if (remaining.length > 0) {
          return Response.json(
            {
              error: 'Some devices belong to multiple groups',
              errorCode: 'error.group.exclusive_conflict',
              code: 'group_exclusive_conflict',
              enabled: false,
              conflicts: remaining,
            },
            { status: 409 },
          );
        }
        this.groups = working;
        this.settings.groupExclusiveDevices = true;
        return json({ success: true, enabled: true, conflicts: [] });
      }
    }
    if (path === 'groups/reorder') {
      this.groups
        .sort((a, b) => body.order.indexOf(a.id) - body.order.indexOf(b.id))
        .forEach((group, i) => (group.sortOrder = i));
      return json(ok);
    }
    if (path.startsWith('groups/')) {
      const [, id, action] = path.split('/');
      const group = this.groups.find((item) => item.id === id);
      if (!group) throw Error('ENOENT');
      if (action === 'devices') {
        if (method === 'DELETE') {
          group.deviceIds = group.deviceIds.filter((deviceId) => !body.deviceIds.includes(deviceId));
          return json(ok);
        }
        const exclusive = !!this.settings.groupExclusiveDevices;
        const moveFromOtherGroups = !!body.moveFromOtherGroups;
        const addedDeviceIds: string[] = [];
        const alreadyInGroup: string[] = [];
        const movedFromGroups: Record<string, string> = {};
        const conflicts: { deviceId: string; groupId: string; groupName: string }[] = [];
        const uniqueIds = [...new Set<string>((body.deviceIds || []).map((v: string) => v.trim()).filter(Boolean))];
        for (const deviceId of uniqueIds) {
          const inTarget = group.deviceIds.includes(deviceId);
          const otherGroup = exclusive
            ? this.groups.find((item) => item.id !== group.id && item.deviceIds.includes(deviceId))
            : undefined;
          if (otherGroup) {
            if (moveFromOtherGroups) {
              for (const item of this.groups) {
                if (item.id !== group.id) {
                  item.deviceIds = item.deviceIds.filter((entry) => entry !== deviceId);
                }
              }
              movedFromGroups[deviceId] = otherGroup.name || otherGroup.id;
            } else if (!inTarget) {
              conflicts.push({
                deviceId,
                groupId: otherGroup.id,
                groupName: otherGroup.name,
              });
              continue;
            }
          }
          if (inTarget) {
            alreadyInGroup.push(deviceId);
          } else {
            group.deviceIds.push(deviceId);
            addedDeviceIds.push(deviceId);
          }
        }
        return json({
          success: true,
          addedDeviceIds,
          alreadyInGroup,
          movedFromGroups,
          conflicts,
          exclusiveEnabled: exclusive,
        });
      } else if (action === 'script') group.scriptPath = body.scriptPath;
      else if (action === 'script-config') {
        const key = id + '/' + (body.scriptPath || query.get('script'));
        if (method === 'POST') this.overrides.set(key, body.config);
        if (method === 'DELETE') this.overrides.delete(key);
        return json(this.overrides.get(key) || {});
      } else if (method === 'DELETE') this.groups = this.groups.filter((item) => item !== group);
      else if (method === 'PUT') group.name = body.name;
      return json(ok);
    }
    if (path === 'mcp/token') {
      if (method === 'POST') this.token = 'preview-' + this.nextId++;
      if (method === 'DELETE') this.token = '';
      return json({ success: true, enabled: !!this.token, token: this.token });
    }
    if (path === 'update/status' || path === 'update/check')
      return json({
        currentVersion: this.data.version,
        config: { enabled: false },
        state: { stage: 'idle', latestVersion: this.data.version, hasUpdate: false },
      });
    if (path === 'download-bind-script')
      return new Response(
        '-- XXTCloudControl · ' +
          this.data.copy.requiresServer +
          '\nreturn { host = "console.example", port = 46980 }\n',
      );
    if (path === 'scripts/selectable') {
      return json({
        scripts: this.server.selectableScripts().map(({ name, path }) => ({ name, path })),
      });
    }
    if (path === 'scripts/start-state') return json({ states: {} });
    if (path === 'scripts/config' || path === 'scripts/config-status') {
      const name = body.name || query.get('name');
      const file = this.server.selectableScripts().find(script => script.name === name)?.configFile;
      if (!file) {
        if (path === 'scripts/config-status') return json({ configurable: false });
        return Response.json({ error: 'ENOENT' }, { status: 404 });
      }
      let config: Fields = {};
      try {
        config = JSON.parse(await this.server.file(file).text());
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'ENOENT') throw error;
      }
      if (path === 'scripts/config-status') return json({ configurable: !!config.UI?.length });
      if (method === 'POST') {
        config.Config = body.config;
        this.server.write(file, new Blob([JSON.stringify(config, null, 2)]));
      }
      return json(config);
    }
    if (path === 'scripts/send' || path === 'scripts/send-and-start') {
      const start = path === 'scripts/send-and-start';
      const deviceSelected = body.name === '__device_selected__' || (start && !body.name);
      const script = deviceSelected ? undefined : this.server.selectableScripts().find(item => item.name === body.name);
      if (!script && !deviceSelected) throw Error('ENOENT');
      let globalConfig: Fields | undefined;
      if (start && script?.configFile) {
        try {
          globalConfig = JSON.parse(await this.server.file(script.configFile).text()).Config;
        } catch {}
      }
      for (const id of body.devices) {
        const device = this.device(id);
        const name = script?.name ?? device.script.select;
        if (script) {
          this.copyScript(script.source, device, script.target, script.directory);
          device.script.select = script.path;
        }
        device.system.messageCode = start ? 'device.script.started' : 'device.script.uploaded';
        if (start) {
          device.script.running = true;
          device.script.paused = false;
          const groupId = (body.selectedGroups || []).find((id: string) =>
            this.groups.some((g) => g.id === id && g.deviceIds.includes(device.udid)),
          );
          const config = this.overrides.get(groupId + '/' + name) ?? globalConfig;
          const form = this.data.copy.scriptForm;
          const mode = config?.[form.mode];
          const detail = mode === 1 ? form.fast : mode === 2 ? form.safe : this.data.copy.ready;
          this.log(device, name + '  ▸  ' + detail);
        } else this.log(device, name);
      }
      return json(ok);
    }
    if (path.startsWith('server-files/')) return this.serverFiles(path.slice(13), request, body);
    if (path.startsWith('transfer/')) {
      if (path === 'transfer/pull-from-device') {
        const file = this.device(body.deviceSN).files.file(body.sourcePath);
        this.server.write(pathKey(body.category, body.path), file);
        const token = 'transfer-' + this.nextId++;
        this.emit({
          type: 'transfer/send/complete',
          udid: body.deviceSN,
          body: { token, savePath: body.path, success: true },
        });
        return json({ success: true, token });
      }
      if (path === 'transfer/push-to-device' || path === 'transfer/push-to-devices') {
        const file = this.server.file(pathKey(body.category, body.path));
        const results = (body.deviceSNs || [body.deviceSN]).map((id: string) => {
          this.device(id).files.write(body.targetPath, file);
          this.emit({
            type: 'transfer/fetch/complete',
            udid: id,
            body: { targetPath: body.targetPath, success: true },
          });
          return { success: true, deviceSN: id };
        });
        return json({ success: true, results, totalBytes: file.size });
      }
    }
    if (path === 'devices/snapshot-save-batch') {
      const results = [];
      for (const id of body.deviceIds || []) {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 600;
        screenFor(id).draw(canvas);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
        if (!blob) throw Error('PNG');
        const name = id + '.png';
        this.server.write('reports/' + name, blob);
        results.push({ udid: id, ok: true, path: name });
      }
      return json({ success: true, results, successCount: results.length, totalCount: results.length });
    }
    return Response.json({ error: this.data.copy.requiresServer }, { status: 501 });
  }

  private groupExclusiveConflicts(source = this.groups) {
    const memberships = new Map<string, { groupId: string; groupName: string }[]>();
    for (const group of source) {
      const seen = new Set<string>();
      for (const deviceId of group.deviceIds) {
        if (!deviceId || seen.has(deviceId)) continue;
        seen.add(deviceId);
        const list = memberships.get(deviceId) || [];
        list.push({ groupId: group.id, groupName: group.name });
        memberships.set(deviceId, list);
      }
    }
    const conflicts = [];
    for (const [deviceId, groups] of memberships) {
      if (groups.length < 2) continue;
      const device = this.devices.get(deviceId);
      conflicts.push({
        deviceId,
        deviceName: device?.system?.name || '',
        ip: device?.system?.ip || '',
        port: device?.system?.port || 0,
        missing: !device,
        groups,
      });
    }
    conflicts.sort((a, b) => {
      if (a.missing !== b.missing) return a.missing ? 1 : -1;
      const aName = (a.deviceName || a.deviceId).toLowerCase();
      const bName = (b.deviceName || b.deviceId).toLowerCase();
      return aName.localeCompare(bName) || a.deviceId.localeCompare(b.deviceId);
    });
    return conflicts;
  }

  private copyScript(source: string, device: Device, target: string, directory: boolean) {
    if (!directory) {
      device.files.write(target, this.server.file(source));
      return;
    }
    if (target) device.files.write(target, null);
    for (const file of this.server.list(source))
      this.copyScript(pathKey(source, file.name), device, pathKey(target, file.name), file.type === 'dir');
  }

  private async serverFiles(action: string, request: Request, body: Fields) {
    const q = new URL(request.url).searchParams;
    const dir = pathKey(body.category || q.get('category') || 'files', body.path || q.get('path') || '');
    if (action === 'list') return Response.json({ files: this.server.list(dir) });
    if (action === 'read') return Response.json({ content: await this.server.file(dir).text() });
    if (action === 'save') this.server.write(dir, new Blob([body.content]));
    else if (action === 'create')
      this.server.write(
        pathKey(dir, body.name),
        body.type === 'dir' || body.type === 'directory' ? null : new Blob([]),
        true,
      );
    else if (action === 'rename')
      this.server.copy(pathKey(dir, body.oldName), pathKey(dir, body.newName), true);
    else if (action === 'delete') this.server.remove(dir);
    else if (action === 'upload') {
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof File)) throw Error('EINVAL');
      const path = pathKey(String(form.get('path') || ''), file.name);
      this.server.write(pathKey(String(form.get('category') || 'files'), path), file);
      return Response.json({ success: true, path });
    } else if (action.startsWith('download/'))
      return new Response(this.server.file(decodeURIComponent(action.slice(9))));
    else if (['batch-copy', 'batch-move', 'batch-delete'].includes(action)) {
      const errorItems = [];
      for (const name of body.items) {
        try {
          if (action === 'batch-delete') this.server.remove(pathKey(dir, name));
          else
            this.server.copy(
              pathKey(body.srcCategory, body.srcPath, name),
              pathKey(body.dstCategory, body.dstPath, name),
              action === 'batch-move',
            );
        } catch (error) {
          errorItems.push({ item: name, error: String(error) });
        }
      }
      return Response.json({
        success: !errorItems.length,
        totalCount: body.items.length,
        successCount: body.items.length - errorItems.length,
        errorItems,
      });
    } else return Response.json({ error: this.data.copy.requiresServer }, { status: 501 });
    return Response.json(ok);
  }

  async socket(message: Fields) {
    const args = message.body || {};
    if (message.type === 'control/devices' || message.type === 'control/refresh') {
      const body = Object.fromEntries([...this.devices].map(([id, d]) => [id, this.snapshot(d)]));
      this.emit({ type: 'control/devices', serverInstance: 'preview', body });
      return;
    }
    for (const id of args.devices || []) {
      const device = this.device(id);
      if (message.type === 'control/log/subscribe') {
        if (this.subscriptions.has(id)) continue;
        this.subscriptions.add(id);
        this.emit({ type: 'system/log/push', udid: id, body: { chunk: device.logs.join('') } });
      } else if (message.type === 'control/log/unsubscribe') this.subscriptions.delete(id);
      else if (message.type === 'control/http') await this.deviceHttp(device, args);
      else if (message.type === 'control/command') {
        const envelope = {
          type: args.type,
          udid: id,
          requestId: args.requestId,
          deviceSession: device.deviceSession,
        };
        try {
          const body = await this.command(device, args.type, args.body || {});
          this.emit({ ...envelope, body });
        } catch (error) {
          this.emit({ ...envelope, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  }

  private async command(device: Device, type: string, body: Fields) {
    const files = device.files,
      screen = screenFor(device.udid);
    switch (type) {
      case 'file/list':
        return files.list(body.path);
      case 'file/get':
        return encodeBlob(files.file(body.path));
      case 'file/put':
        files.write(body.path, body.directory ? null : decodeBlob(body.data || ''));
        break;
      case 'file/delete':
        files.remove(body.path);
        break;
      case 'file/move':
      case 'file/copy':
        files.copy(body.from, body.to, type === 'file/move');
        break;
      case 'script/selected/put':
        device.script.select = body.name;
        this.update(device);
        break;
      case 'script/stop':
      case 'script/pause':
      case 'script/resume':
        device.script.running = type !== 'script/stop';
        device.script.paused = type === 'script/pause';
        device.system.messageCode = type === 'script/stop' ? 'device.command.script_stop' : '';
        this.log(device, device.script.select + ' · ' + type.split('/')[1]);
        break;
      case 'proc-value/put':
        device.variables.set(body.key, body.value);
        this.log(device, body.key + ' = ' + body.value);
        break;
      case 'proc-queue/push': {
        const values = device.variables.get(body.key);
        device.variables.set(body.key, [...(Array.isArray(values) ? values : []), body.value]);
        this.log(device, body.key + ' ← ' + body.value);
        break;
      }
      case 'touch/down':
      case 'touch/move':
        screen.touch(type.slice(6), body.x / device.system.scrw, body.y / device.system.scrh);
        break;
      case 'touch/up':
        screen.touch('up');
        break;
      case 'touch/wheel-async':
        screen.page = body.deltaY > 0 ? 1 : 0;
        screen.changed();
        break;
      case 'key/down':
      case 'key/up':
        screen.key(body.code, type.slice(4));
        break;
      case 'key/global-keyboard':
        return {
          action: body.action,
          owner: body.owner,
          ok: true,
          supported: true,
          connected: body.action === 'connect',
        };
      case 'pasteboard/read':
        return { uti: 'public.utf8-plain-text', data: await encodeBlob(new Blob([screen.clipboard])) };
      case 'pasteboard/write':
        screen.clipboard = await decodeBlob(body.data || '').text();
        break;
      case 'system/respring':
      case 'system/reboot':
        screen.key('home');
        device.script.running = false;
        this.log(device, this.data.copy.ready);
        break;
      default:
        throw Error(this.data.copy.requiresServer);
    }
    return body;
  }

  private async deviceHttp(device: Device, args: Fields) {
    const input = args.body ? JSON.parse(await decodeBlob(args.body).text()) : {};
    let response: Fields = { code: 0 },
      statusCode = 200;
    const screen = screenFor(device.udid);
    switch (args.path) {
      case '/deviceinfo':
        response.data = {
          ...device.system,
          deviceid: device.udid,
          devname: device.system.name,
          wifi_ip: device.system.ip,
          sysversion: device.system.version,
          zeversion: device.app.version,
          pkgtype: device.app.pkgtype,
          battery_level: device.system.battery,
          is_running: device.script.running,
          is_paused: device.script.paused,
        };
        break;
      case '/set_device_name':
        device.system.name = input.name;
        this.update(device);
        break;
      case '/lock_screen':
      case '/unlock_screen':
        screen.locked = args.path === '/lock_screen';
        screen.changed();
        break;
      case '/set_brightness':
      case '/set_volume':
        device.system[args.path.slice(5)] = args.query?.level ?? input.level;
        break;
      case '/runtime_settings/status':
        response = device.runtime;
        break;
      case '/runtime_settings/apply':
        device.runtime.active = input.settings;
        device.runtime.revision++;
        device.runtime.transaction_id = args.requestId;
        device.runtime.last_result = {
          transaction_id: args.requestId,
          revision: device.runtime.revision,
          phase: 'completed',
        };
        response = device.runtime;
        break;
      default:
        statusCode = 501;
        response = { error: this.data.copy.requiresServer };
    }
    this.emit({
      type: 'http/response',
      udid: device.udid,
      body: {
        requestId: args.requestId,
        statusCode,
        body: await encodeBlob(new Blob([JSON.stringify(response)])),
      },
    });
  }
}

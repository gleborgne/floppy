import { EventEmitter } from "node:events";
import { describe, it, expect, vi } from "vitest";
import { portTransport, toFloat32 } from "../src/index.ts";
import bodyElectron from "../src/index.ts";
import bodyHub from "../../hub/src/index.ts";
import { Kernel } from "@floppy/core";
import type { BodyHub } from "@floppy/contracts";

it("l'hôte coupe le son du bureau, y compris après reconnexion du port, et retire ses écouteurs à l'arrêt", async () => {
  const parent = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
  const k = new Kernel({ host: parent, logger() {}, plugins: [bodyHub, bodyElectron] });
  const makePort = () => {
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn(), start() {}, close() { port.emit('close'); } });
    return port;
  };
  const connect = (locked: boolean) => {
    const port = makePort();
    parent.emit('message', { data: { type: 'body-port', locked }, ports: [port] });
    port.emit('message', { data: { j: { type: 'hello', name: 'Avatar', capabilities: ['voice'] } } });
    return port;
  };
  try {
    await k.applyConfig({ plugins: [{ id: 'hub', plugin: 'body-hub' }, { id: 'electron', plugin: 'body-electron' }] });
    const port = connect(false);
    const hub = k.service<BodyHub>('body')!;
    const audio = new Uint8Array([1]);
    hub.sendAudio('avatar', audio);
    expect(port.postMessage).toHaveBeenLastCalledWith({ a: audio });
    parent.emit('message', { data: { type: 'session-lock', locked: true } });
    expect(port.postMessage).toHaveBeenLastCalledWith({ j: { type: 'speech.mute', on: true } });
    const count = port.postMessage.mock.calls.length;
    hub.sendAudio('avatar', audio);
    expect(port.postMessage).toHaveBeenCalledTimes(count);
    port.close();
    const reloaded = connect(true);
    expect(reloaded.postMessage).toHaveBeenCalledWith({ j: { type: 'speech.mute', on: true } });
    reloaded.postMessage.mockClear();
    hub.sendAudio('avatar', audio);
    expect(reloaded.postMessage).not.toHaveBeenCalled();
    parent.emit('message', { data: { type: 'session-lock', locked: false } });
    hub.sendAudio('avatar', audio);
    expect(reloaded.postMessage).toHaveBeenLastCalledWith({ a: audio });
  } finally { await k.stopAll(); }
  expect(parent.listenerCount('message')).toBe(0);
});

it("un bureau verrouillé jette le son, conserve le texte et annonce son état à chaque connexion", () => {
  const port = Object.assign(new EventEmitter(), { postMessage: vi.fn(), start() {}, close() {} });
  const transport = portTransport(port, true);
  port.emit('message', { data: { j: { type: 'hello' } } });
  expect(port.postMessage).toHaveBeenLastCalledWith({ j: { type: 'speech.mute', on: true } });
  const audio = new Uint8Array([1, 2]);
  transport.sendAudio(audio);
  transport.send({ type: 'reply.done', text: 'Bonjour' });
  expect(port.postMessage).toHaveBeenLastCalledWith({ j: { type: 'reply.done', text: 'Bonjour' } });
  expect(port.postMessage.mock.calls.some(([m]) => 'a' in m)).toBe(false);
  transport.setLocked(false);
  expect(port.postMessage).toHaveBeenLastCalledWith({ j: { type: 'speech.mute', on: false } });
  transport.sendAudio(audio);
  expect(port.postMessage).toHaveBeenLastCalledWith({ a: audio });
  transport.setLocked(true);
  const count = port.postMessage.mock.calls.length;
  transport.sendAudio(audio);
  expect(port.postMessage).toHaveBeenCalledTimes(count);
});

describe("toFloat32 (audio du micro reçu par le MessagePort)", () => {
  const src = new Float32Array([0.5, -0.25, 1]);
  it("garde un Float32Array", () => expect(toFloat32(src)).toBe(src));
  it("relit un ArrayBuffer", () => expect([...toFloat32(src.buffer.slice(0))]).toEqual([0.5, -0.25, 1]));
  it("relit des OCTETS comme des float32 (jamais élément par élément)", () => {
    const bytes = new Uint8Array(src.buffer.slice(0));
    expect([...toFloat32(bytes)]).toEqual([0.5, -0.25, 1]);
    expect([...toFloat32(Buffer.from(bytes))]).toEqual([0.5, -0.25, 1]);
  });
});

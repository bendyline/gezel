import { describe, expect, it } from 'vitest';
import { MessageGezelInputSchema } from '../../tools/inputs/team.js';
import { GezelTargetArgNormalizer } from './gezel-target-arg-normalizer.js';

const run = (tool: string, args: Record<string, unknown>) =>
  GezelTargetArgNormalizer.preProcess!(tool, args, {} as never);

describe('GezelTargetArgNormalizer', () => {
  it('moves gezelId to gezel so the call validates', async () => {
    const args = { gezelId: 'leonor', message: 'Write the report.' };
    const result = await run('message_gezel', args);
    expect(result).toEqual({
      kind: 'allow',
      args: { gezel: 'leonor', message: 'Write the report.' },
    });
    expect(MessageGezelInputSchema.safeParse((result as { args: unknown }).args).success).toBe(
      true,
    );
    expect(args).toHaveProperty('gezelId', 'leonor');
  });

  it('keeps an explicit gezel and drops the stale alias', async () => {
    await expect(
      run('ask_gezel', { gezel: 'reza', gezelId: 'leonor', question: 'Is it done?' }),
    ).resolves.toEqual({ kind: 'allow', args: { gezel: 'reza', question: 'Is it done?' } });
  });

  it('fills a blank gezel from gezelId', async () => {
    await expect(
      run('message_gezel', { gezel: ' ', gezelId: 'leonor', message: 'x' }),
    ).resolves.toEqual({ kind: 'allow', args: { gezel: 'leonor', message: 'x' } });
  });

  it('leaves other tools and calls without the alias alone', async () => {
    await expect(run('assign_task', { ref: 'a/1', gezelId: 'leonor' })).resolves.toEqual({
      kind: 'allow',
    });
    await expect(run('message_gezel', { gezel: 'leonor', message: 'x' })).resolves.toEqual({
      kind: 'allow',
    });
  });

  it('advertises the target first, so a grammar writes it before the body', () => {
    expect(Object.keys(MessageGezelInputSchema.shape)[0]).toBe('gezel');
    expect(MessageGezelInputSchema.shape).not.toHaveProperty('gezelId');
  });

  it('still fails a call that names no one', () => {
    expect(MessageGezelInputSchema.safeParse({ message: 'Write the report.' }).success).toBe(false);
  });
});

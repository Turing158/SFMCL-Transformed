import { gzipSync } from 'node:zlib';

// Vanilla level.dat, before the client generates chunks or adds a player.
// Use the game's NBT types explicitly, including the three vanilla dimensions.
export function flatWorld(name, version = '1.20.1') {
  const dataVersion = { '1.20.1': 3465, '1.21.1': 3955 }[version];
  if (!dataVersion) throw new Error('Unsupported flat-world fixture version: ' + version);
  function number(bytes, value) {
    const data = Buffer.alloc(bytes);
    if (bytes === 8) data.writeBigInt64BE(BigInt(value));
    else data.writeIntBE(value, 0, bytes);
    return data;
  }
  function utf8(value) {
    const data = Buffer.from(value);
    return Buffer.concat([number(2, data.length), data]);
  }
  const byte = value => [1, number(1, value)];
  const int = value => [3, number(4, value)];
  const long = value => [4, number(8, value)];
  const string = value => [8, utf8(value)];
  const list = (type, elements) => [9, Buffer.concat([
    number(1, type), number(4, elements.length), ...elements.map(([, data]) => data),
  ])];
  const compound = fields => [10, Buffer.concat([
    ...Object.entries(fields).flatMap(([key, [type, value]]) => [number(1, type), utf8(key), value]),
    Buffer.alloc(1),
  ])];
  const dimension = (type, generator) => compound({ type: string(type), generator: compound(generator) });
  const layer = (block, height) => compound({ block: string('minecraft:' + block), height: int(height) });
  const dimensions = compound({
    'minecraft:overworld': dimension('minecraft:overworld', {
      type: string('minecraft:flat'), settings: compound({
        biome: string('minecraft:plains'), lakes: byte(0), features: byte(0), structure_overrides: list(8, []),
        layers: list(10, [layer('bedrock', 1), layer('dirt', 2), layer('grass_block', 1)]),
      }),
    }),
    'minecraft:the_nether': dimension('minecraft:the_nether', {
      type: string('minecraft:noise'), settings: string('minecraft:nether'),
      biome_source: compound({ type: string('minecraft:multi_noise'), preset: string('minecraft:nether') }),
    }),
    'minecraft:the_end': dimension('minecraft:the_end', {
      type: string('minecraft:noise'), settings: string('minecraft:end'),
      biome_source: compound({ type: string('minecraft:the_end') }),
    }),
  });
  const [, root] = compound({ Data: compound({
    LevelName: string(name), DataVersion: int(dataVersion), version: int(19133),
    Version: compound({ Name: string(version), Id: int(dataVersion), Series: string('main'), Snapshot: byte(0) }),
    GameType: int(1), Difficulty: byte(0), SpawnX: int(0), SpawnY: int(-60), SpawnZ: int(0),
    initialized: byte(1), Time: long(6000), DayTime: long(6000), DragonFight: compound({}),
    GameRules: compound({ doDaylightCycle: string('false'), doWeatherCycle: string('false') }),
    DataPacks: compound({ Enabled: list(8, [string('vanilla')]), Disabled: list(8, []) }),
    WorldGenSettings: compound({ seed: long(1), generate_features: byte(0), bonus_chest: byte(0), dimensions }),
  }) });
  return gzipSync(Buffer.concat([number(1, 10), utf8(''), root]));
}

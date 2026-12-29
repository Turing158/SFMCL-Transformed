import { fileURLToPath } from 'node:url';

function apiRoot(value) {
  if (typeof value !== 'string') return false;
  const url = new URL(value);
  return url.protocol === 'https:' && url.hostname && !url.username && !url.password &&
    url.href === url.origin + '/';
}

function sharedNode(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 512) return false;
  const url = new URL(value);
  const websocket = ['ws:', 'wss:'].includes(url.protocol);
  return (websocket || ['tcp:', 'udp:', 'quic:'].includes(url.protocol)) &&
    url.hostname && !url.username && !url.password && (websocket && !url.port || Number(url.port) > 0);
}

function validMultiplayerConfig(value) {
  try {
    const config = JSON.parse(value);
    const { api_url, fallback_api_urls = [], shared_node_urls = [] } = config;
    // Reject unrelated fields before embedding the JSON in the executable.
    return Object.keys(config).every(key => ['api_url', 'fallback_api_urls', 'shared_node_urls'].includes(key)) &&
      apiRoot(api_url) && Array.isArray(fallback_api_urls) && fallback_api_urls.length <= 4 &&
      fallback_api_urls.every(apiRoot) && Array.isArray(shared_node_urls) &&
      shared_node_urls.length <= 20 && shared_node_urls.every(sharedNode);
  } catch {
    // JSON and URL parser errors can contain the original input.
    return false;
  }
}

export function checkBuildChannels(env) {
  const clientId = env.SFMCL_T_LITTLESKIN_CLIENT_ID?.trim();
  const multiplayer = env.SFMCL_T_PLAYTOGETHER_CONFIG?.trim();
  const curseforge = env.SFMCL_T_BUNDLED_CURSEFORGE_API_KEY?.trim();
  if (!clientId) {
    console.warn('Set SFMCL_T_LITTLESKIN_CLIENT_ID to enable LittleSkin browser login on clean installs.');
  } else if (!/^[0-9]+$/.test(clientId)) {
    throw new Error('Expected a numeric LittleSkin public Client ID. Do not supply a client secret.');
  } else {
    console.log('LittleSkin browser login: public Client ID available for packaging.');
  }
  if (!multiplayer) {
    console.warn('Set SFMCL_T_PLAYTOGETHER_CONFIG to enable SFMCL multiplayer on clean installs.');
  } else if (Buffer.byteLength(multiplayer) > 65536 || !validMultiplayerConfig(multiplayer)) {
    throw new Error('Invalid SFMCL_T_PLAYTOGETHER_CONFIG. Check the API roots and shared nodes.');
  } else {
    console.log('SFMCL multiplayer configuration available for packaging.');
  }
  if (!curseforge) {
    console.warn('Set SFMCL_T_BUNDLED_CURSEFORGE_API_KEY to enable the official CurseForge API on clean installs.');
  } else if (curseforge.length > 65536 || !/^[!-~]+$/.test(curseforge)) {
    throw new Error('Invalid SFMCL_T_BUNDLED_CURSEFORGE_API_KEY. Expected a single API key.');
  } else {
    console.log('CurseForge API key available for packaging.');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    checkBuildChannels(process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

package sfmcl.skin;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.instrument.Instrumentation;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.Signature;
import java.util.Base64;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.FutureTask;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.jar.JarFile;

/** A per-game, loopback-only texture service. No launcher process is required. */
public final class OfflineSkinAgent {
    private OfflineSkinAgent() {}

    public static void premain(String argument, Instrumentation instrumentation) throws Exception {
        String[] fields = new String(Base64.getDecoder().decode(argument), StandardCharsets.UTF_8).split("\n", -1);
        if (fields.length != 5 || !fields[0].matches("[0-9a-f]{32}")
                || !fields[1].matches("[A-Za-z0-9_]{1,16}")
                || !(fields[2].equals("true") || fields[2].equals("false"))) {
            throw new IllegalArgumentException("Invalid offline skin configuration");
        }
        byte[] skin = Files.readAllBytes(Paths.get(fields[3]));
        if (skin.length > 4 * 1024 * 1024 || skin.length < 33) {
            throw new IllegalArgumentException("Invalid offline skin size");
        }
        StringBuilder hash = new StringBuilder();
        for (byte value : MessageDigest.getInstance("SHA-256").digest(skin)) {
            hash.append(String.format("%02x", value & 255));
        }
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        KeyPair keys = generator.generateKeyPair();
        // HttpServer's dispatcher inherits daemon status from its creator. All
        // service threads must be daemons so a normal game exit can finish.
        FutureTask<HttpServer> start = new FutureTask<>(() -> {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 16);
            ThreadPoolExecutor workers = new ThreadPoolExecutor(0, 4, 30, TimeUnit.SECONDS,
                    new ArrayBlockingQueue<Runnable>(16), task -> daemon(task, "SFMCL skin request"));
            server.setExecutor(workers);
            String prefix = "/" + UUID.randomUUID().toString() + "/";
            String base = "http://127.0.0.1:" + server.getAddress().getPort() + prefix;
            String textures = "{\"timestamp\":" + System.currentTimeMillis()
                    + ",\"profileId\":\"" + fields[0] + "\",\"profileName\":\"" + fields[1]
                    + "\",\"signatureRequired\":true,\"textures\":{\"SKIN\":{\"url\":\""
                    + base + "textures/" + hash + "\",\"metadata\":{\"model\":\""
                    + (Boolean.parseBoolean(fields[2]) ? "slim" : "default") + "\"}}}}";
            String value = encode(textures.getBytes(StandardCharsets.UTF_8));
            Signature signer = Signature.getInstance("SHA1withRSA");
            signer.initSign(keys.getPrivate());
            signer.update(value.getBytes(StandardCharsets.UTF_8));
            String identity = "{\"id\":\"" + fields[0] + "\",\"name\":\"" + fields[1] + "\"}";
            String profile = identity.substring(0, identity.length() - 1)
                    + ",\"properties\":[{\"name\":\"textures\",\"value\":\"" + value
                    + "\",\"signature\":\"" + encode(signer.sign()) + "\"}]}";
            String publicKey = "-----BEGIN PUBLIC KEY-----\n"
                    + encode(keys.getPublic().getEncoded()) + "\n-----END PUBLIC KEY-----";
            String metadata = "{\"meta\":{\"serverName\":\"SFMCL Offline Skin\","
                    + "\"feature.no_mojang_namespace\":true},\"skinDomains\":[\"127.0.0.1\"],"
                    + "\"signaturePublickey\":\"" + publicKey.replace("\n", "\\n") + "\"}";
            server.createContext(prefix, exchange -> {
                try {
                    String route = exchange.getRequestURI().getPath().substring(prefix.length());
                    String method = exchange.getRequestMethod();
                    if (method.equals("GET") && route.isEmpty()) {
                        json(exchange, 200, metadata);
                    } else if (method.equals("GET") && route.equals("textures/" + hash)) {
                        reply(exchange, 200, "image/png", skin);
                    } else if (method.equals("GET") && route.equals("sessionserver/session/minecraft/profile/" + fields[0])) {
                        json(exchange, 200, profile);
                    } else if (method.equals("GET") && route.equalsIgnoreCase("users/profiles/minecraft/" + fields[1])) {
                        json(exchange, 200, identity);
                    } else if (method.equals("POST") && route.equals("api/profiles/minecraft")) {
                        // Only a local offline name is exposed. A small, strict
                        // JSON string-array reader avoids accepting arbitrary bodies.
                        String names = new String(readLimited(exchange.getRequestBody()), StandardCharsets.UTF_8);
                        if (!names.matches("\\s*\\[\\s*(?:\"[A-Za-z0-9_]{1,16}\"\\s*(?:,\\s*\"[A-Za-z0-9_]{1,16}\"\\s*)*)?\\]\\s*")) {
                            json(exchange, 400, "{}");
                        } else {
                            boolean found = false;
                            for (String name : names.replace("[", "").replace("]", "").split(",")) {
                                if (name.trim().equalsIgnoreCase("\"" + fields[1] + "\"")) found = true;
                            }
                            json(exchange, 200, found ? "[" + identity + "]" : "[]");
                        }
                    } else if (method.equals("POST") && route.equals("sessionserver/session/minecraft/join")) {
                        // This service provides textures, never online authentication.
                        json(exchange, 403, "{\"error\":\"ForbiddenOperationException\",\"errorMessage\":\"Offline account\"}");
                    } else {
                        reply(exchange, 204, "application/json", new byte[0]);
                    }
                } catch (IOException | RuntimeException error) {
                    exchange.close();
                }
            });
            Runtime.getRuntime().addShutdownHook(new Thread(() -> {
                server.stop(0);
                workers.shutdownNow();
            }, "SFMCL skin shutdown"));
            System.setProperty("authlibinjector.yggdrasil.prefetched", encode(metadata.getBytes(StandardCharsets.UTF_8)));
            System.setProperty("sfmcl.offlineSkin.api", base);
            server.start();
            return server;
        });
        daemon(start, "SFMCL skin service").start();
        start.get(15, TimeUnit.SECONDS);
        // Use the publisher's unchanged, pinned JAR through the system loader,
        // exactly as a Java agent. It handles authlib and Minecraft compatibility.
        instrumentation.appendToSystemClassLoaderSearch(new JarFile(fields[4]));
        Class<?> injector = Class.forName("moe.yushi.authlibinjector.Premain", true, ClassLoader.getSystemClassLoader());
        System.setProperty("authlibinjector.noShowServerName", "true");
        injector.getMethod("premain", String.class, Instrumentation.class)
                .invoke(null, System.getProperty("sfmcl.offlineSkin.api"), instrumentation);
        System.out.println("[SFMCL] Offline skin ready: " + fields[1]
                + " (" + (Boolean.parseBoolean(fields[2]) ? "slim" : "default") + ")");
    }

    private static Thread daemon(Runnable task, String name) {
        Thread thread = new Thread(task, name);
        thread.setDaemon(true);
        return thread;
    }

    private static String encode(byte[] bytes) {
        return Base64.getEncoder().encodeToString(bytes);
    }

    private static byte[] readLimited(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[512];
        int count;
        while ((count = input.read(buffer)) != -1) {
            if (output.size() + count > 4096) throw new IOException("Request too large");
            output.write(buffer, 0, count);
        }
        return output.toByteArray();
    }

    private static void json(HttpExchange exchange, int status, String body) throws IOException {
        reply(exchange, status, "application/json; charset=utf-8", body.getBytes(StandardCharsets.UTF_8));
    }

    private static void reply(HttpExchange exchange, int status, String contentType, byte[] bytes) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", contentType);
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
        exchange.sendResponseHeaders(status, status == 204 ? -1 : bytes.length);
        if (status != 204) exchange.getResponseBody().write(bytes);
        exchange.close();
    }
}

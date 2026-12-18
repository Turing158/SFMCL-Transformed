import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.authlib.GameProfile;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;

/** Exercises the real Mojang session service, not a mock transformation. */
public class CheckSkin {
    public static void main(String[] args) throws Exception {
        String base = System.getProperty("sfmcl.offlineSkin.api");
        String id = "36532b5ec4423dbba24cc7e55d0f979a";
        String name = "OfflineSkinQA";
        JsonObject metadata = json(base);
        HttpURLConnection names = (HttpURLConnection) new URL(base + "api/profiles/minecraft").openConnection();
        names.setConnectTimeout(5000);
        names.setReadTimeout(5000);
        names.setRequestMethod("POST");
        names.setDoOutput(true);
        names.getOutputStream().write("[\"OfflineSkinQA\",\"OtherPlayer\"]".getBytes(StandardCharsets.UTF_8));
        names.getOutputStream().close();
        require(names.getResponseCode() == 200, "Name lookup failed");
        require(json(base + "users/profiles/minecraft/" + name.toLowerCase()).get("id").getAsString().equals(id), "Wrong name lookup UUID");
        JsonObject profile = json(base + "sessionserver/session/minecraft/profile/" + id + "?unsigned=false");
        JsonObject property = profile.getAsJsonArray("properties").get(0).getAsJsonObject();
        String key = metadata.get("signaturePublickey").getAsString()
                .replace("-----BEGIN PUBLIC KEY-----", "").replace("-----END PUBLIC KEY-----", "").replace("\n", "");
        Signature signature = Signature.getInstance("SHA1withRSA");
        signature.initVerify(KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(key))));
        signature.update(property.get("value").getAsString().getBytes(StandardCharsets.UTF_8));
        require(signature.verify(Base64.getDecoder().decode(property.get("signature").getAsString())), "Invalid signature");

        Class<?> authentication = Class.forName("com.mojang.authlib.yggdrasil.YggdrasilAuthenticationService");
        Object service;
        try {
            service = authentication.getConstructor(Proxy.class, String.class).newInstance(Proxy.NO_PROXY, "test");
        } catch (NoSuchMethodException modern) {
            service = authentication.getConstructor(Proxy.class).newInstance(Proxy.NO_PROXY);
        }
        Object session = authentication.getMethod("createMinecraftSessionService").invoke(service);
        GameProfile gameProfile;
        Object texture;
        try {
            gameProfile = (GameProfile) session.getClass().getMethod("fillProfileProperties", GameProfile.class, boolean.class)
                    .invoke(session, new GameProfile(UUID.fromString("36532b5e-c442-3dbb-a24c-c7e55d0f979a"), name), true);
            Map<?, ?> textures = (Map<?, ?>) session.getClass().getMethod("getTextures", GameProfile.class, boolean.class)
                    .invoke(session, gameProfile, true);
            texture = textures.entrySet().stream().filter(entry -> entry.getKey().toString().equals("SKIN"))
                    .findFirst().get().getValue();
        } catch (NoSuchMethodException modern) {
            Object result = session.getClass().getMethod("fetchProfile", UUID.class, boolean.class)
                    .invoke(session, UUID.fromString("36532b5e-c442-3dbb-a24c-c7e55d0f979a"), true);
            require(result != null, "Session service did not fetch the offline profile");
            gameProfile = (GameProfile) result.getClass().getMethod("profile").invoke(result);
            Method packedMethod = session.getClass().getMethod("getPackedTextures", GameProfile.class);
            Object packed = packedMethod.invoke(session, gameProfile);
            Object textures = session.getClass().getMethod("unpackTextures", packedMethod.getReturnType()).invoke(session, packed);
            texture = textures.getClass().getMethod("skin").invoke(textures);
            require(textures.getClass().getMethod("signatureState").invoke(textures).toString().equals("SIGNED"), "Authlib rejected signature");
        }
        require(gameProfile.getName().equals(name), "Wrong profile name");
        require(texture != null, "Authlib returned no skin");
        String url = (String) texture.getClass().getMethod("getUrl").invoke(texture);
        String model = (String) texture.getClass().getMethod("getMetadata", String.class).invoke(texture, "model");
        require(model.equals(args[0]), "Wrong model: " + model);
        require(Arrays.equals(read(new URL(url)), Files.readAllBytes(Paths.get(args[1]))), "Wrong texture bytes");
        require(((HttpURLConnection) new URL(base + "sessionserver/session/minecraft/profile/00000000000000000000000000000000")
                .openConnection()).getResponseCode() == 204, "Unknown UUID must not receive this skin");
        HttpURLConnection join = (HttpURLConnection) new URL(base + "sessionserver/session/minecraft/join").openConnection();
        join.setRequestMethod("POST");
        require(join.getResponseCode() == 403, "Skin service must not authenticate accounts");
        System.out.println("PASS real authlib: signed " + model + " skin, exact PNG, unknown profile and authentication isolation");
        // The launcher is absent and there are no explicit exits: this process
        // must terminate by itself despite the running HTTP service.
    }

    private static void require(boolean value, String message) {
        if (!value) throw new AssertionError(message);
    }

    private static JsonObject json(String url) throws Exception {
        return new JsonParser().parse(new String(read(new URL(url)), StandardCharsets.UTF_8)).getAsJsonObject();
    }

    private static byte[] read(URL url) throws Exception {
        java.net.URLConnection connection = url.openConnection();
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(5000);
        try (InputStream input = connection.getInputStream()) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return output.toByteArray();
        }
    }
}

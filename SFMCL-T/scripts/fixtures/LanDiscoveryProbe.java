import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** Uses the same wildcard multicast listener and source-IP addressing as vanilla. */
public class LanDiscoveryProbe {
    @SuppressWarnings("deprecation")
    private static MulticastSocket scanner() throws Exception {
        MulticastSocket socket = new MulticastSocket(null);
        socket.setReuseAddress(true);
        socket.bind(new InetSocketAddress(4445));
        socket.joinGroup(InetAddress.getByName("224.0.2.60"));
        socket.setSoTimeout(10000);
        return socket;
    }

    public static void main(String[] args) throws Exception {
        try (MulticastSocket first = scanner(); MulticastSocket second = scanner()) {
            System.out.println("READY");
            System.out.flush();
            for (MulticastSocket socket : new MulticastSocket[] { first, second }) {
                long deadline = System.nanoTime() + 15_000_000_000L;
                boolean found = false;
                while (System.nanoTime() < deadline) {
                    DatagramPacket packet = new DatagramPacket(new byte[1024], 1024);
                    socket.receive(packet);
                    String message = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8);
                    if (!message.startsWith("[MOTD]" + args[0] + "[/MOTD][AD]")) continue;
                    int port = Integer.parseInt(message.substring(message.indexOf("[AD]") + 4, message.indexOf("[/AD]")));
                    try (Socket client = new Socket()) {
                        client.connect(new InetSocketAddress(packet.getAddress(), port), 3000);
                        client.setSoTimeout(3000);
                        client.getOutputStream().write("discovery".getBytes(StandardCharsets.UTF_8));
                        byte[] response = client.getInputStream().readNBytes(9);
                        if (!Arrays.equals(response, "connected".getBytes(StandardCharsets.UTF_8))) {
                            throw new AssertionError("Proxy returned an invalid response");
                        }
                    }
                    System.out.println("DISCOVERED " + packet.getAddress().getHostAddress() + ":" + port + " CONNECTED");
                    found = true;
                    break;
                }
                if (!found) throw new AssertionError("Room was not discovered");
            }
        }
    }
}

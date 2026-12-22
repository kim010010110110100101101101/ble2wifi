package dev.ble2wifi.hook;

import com.android.build.api.instrumentation.AsmClassVisitorFactory;
import com.android.build.api.instrumentation.ClassContext;
import com.android.build.api.instrumentation.ClassData;
import com.android.build.api.instrumentation.InstrumentationParameters;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.gradle.api.provider.ListProperty;
import org.gradle.api.tasks.Input;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.commons.ClassRemapper;
import org.objectweb.asm.commons.Remapper;

public abstract class BleVisitor implements AsmClassVisitorFactory<BleVisitor.Options> {
    public interface Options extends InstrumentationParameters {
        @Input ListProperty<String> getPackages();
    }

    private static final String BRIDGE = "dev/ble2wifi/BridgeBle";
    private static final Set<String> RECEIVER_DESCRIPTORS = Set.of(
        "(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;)Landroid/content/Intent;",
        "(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;I)Landroid/content/Intent;",
        "(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;Ljava/lang/String;Landroid/os/Handler;)Landroid/content/Intent;",
        "(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;Ljava/lang/String;Landroid/os/Handler;I)Landroid/content/Intent;");
    private static final String UNREGISTER_DESCRIPTOR = "(Landroid/content/BroadcastReceiver;)V";
    private static final Map<String, String> TYPES = Map.ofEntries(
        Map.entry("android/bluetooth/BluetoothManager", BRIDGE + "$Manager"),
        Map.entry("android/bluetooth/BluetoothAdapter", BRIDGE + "$Adapter"),
        Map.entry("android/bluetooth/BluetoothDevice", BRIDGE + "$Device"),
        Map.entry("android/bluetooth/BluetoothGatt", BRIDGE + "$Gatt"),
        Map.entry("android/bluetooth/BluetoothGattCallback", BRIDGE + "$GattCallback"),
        Map.entry("android/bluetooth/le/BluetoothLeScanner", BRIDGE + "$Scanner"),
        Map.entry("android/bluetooth/le/ScanCallback", BRIDGE + "$ScanCallback"),
        Map.entry("android/bluetooth/le/ScanResult", BRIDGE + "$ScanResult"),
        Map.entry("android/bluetooth/le/ScanRecord", BRIDGE + "$ScanRecord")
    );

    @Override public boolean isInstrumentable(ClassData data) {
        String name = data.getClassName();
        return !name.startsWith("dev.ble2wifi.BridgeBle") && getParameters().get().getPackages().get().stream()
            .anyMatch(prefix -> name.startsWith(prefix + "."));
    }

    @Override public ClassVisitor createClassVisitor(ClassContext context, ClassVisitor downstream) {
        // Per-class owner -> isContext cache (only filled for the few matched method names below).
        Map<String, Boolean> contextOwners = new HashMap<>();
        ClassVisitor calls = new ClassVisitor(Opcodes.ASM9, downstream) {
            @Override public MethodVisitor visitMethod(int access, String name, String descriptor, String signature, String[] exceptions) {
                MethodVisitor output = super.visitMethod(access, name, descriptor, signature, exceptions);
                return new MethodVisitor(Opcodes.ASM9, output) {
                    @Override public void visitMethodInsn(int opcode, String owner, String name, String descriptor, boolean isInterface) {
                        // Short-circuit on the (cheap) method name/descriptor BEFORE resolving the
                        // owner hierarchy: isContext() calls ClassContext.loadClassData(owner) and
                        // must not run for every INVOKEVIRTUAL in the app.
                        if (opcode == Opcodes.INVOKEVIRTUAL && isContextMethod(name, descriptor) &&
                            isContext(context, owner, contextOwners)) {
                            if (name.equals("getSystemService")) {
                                super.visitMethodInsn(Opcodes.INVOKESTATIC, BRIDGE, name,
                                    "(Landroid/content/Context;Ljava/lang/Class;)Ljava/lang/Object;", false);
                                return;
                            }
                            // Route Context.registerReceiver/unregisterReceiver through BridgeBle so
                            // mock bond/UUID broadcasts can fall back to an app-private action on
                            // Android 14+ (apps cannot send protected broadcasts).
                            super.visitMethodInsn(Opcodes.INVOKESTATIC, BRIDGE, name,
                                "(Landroid/content/Context;" + descriptor.substring(1), false);
                            return;
                        }
                        super.visitMethodInsn(opcode, owner, name, descriptor, isInterface);
                    }
                };
            }
        };
        return new ClassRemapper(calls, new Remapper() {
            @Override public String map(String name) { return TYPES.getOrDefault(name, name); }
        });
    }

    /** The only Context methods that are rewritten; everything else passes through untouched. */
    private static boolean isContextMethod(String name, String descriptor) {
        return (name.equals("getSystemService") && descriptor.equals("(Ljava/lang/Class;)Ljava/lang/Object;")) ||
            (name.equals("registerReceiver") && RECEIVER_DESCRIPTORS.contains(descriptor)) ||
            (name.equals("unregisterReceiver") && descriptor.equals(UNREGISTER_DESCRIPTOR));
    }

    private static boolean isContext(ClassContext context, String owner, Map<String, Boolean> cache) {
        Boolean known = cache.get(owner);
        if (known != null) return known;
        boolean result;
        if (owner.equals("android/content/Context")) {
            result = true;
        } else {
            try {
                ClassData data = context.loadClassData(owner.replace('/', '.'));
                List<String> parents = data == null ? List.of() : data.getSuperClasses();
                result = parents.contains("android.content.Context");
            } catch (RuntimeException unavailable) {
                // A non-app class the classpath cannot resolve is simply not a Context owner.
                result = false;
            }
        }
        cache.put(owner, result);
        return result;
    }
}

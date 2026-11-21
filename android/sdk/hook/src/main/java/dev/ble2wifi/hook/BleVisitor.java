package dev.ble2wifi.hook;

import com.android.build.api.instrumentation.AsmClassVisitorFactory;
import com.android.build.api.instrumentation.ClassContext;
import com.android.build.api.instrumentation.ClassData;
import com.android.build.api.instrumentation.InstrumentationParameters;
import java.util.List;
import java.util.Map;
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
        ClassVisitor calls = new ClassVisitor(Opcodes.ASM9, downstream) {
            @Override public MethodVisitor visitMethod(int access, String name, String descriptor, String signature, String[] exceptions) {
                MethodVisitor output = super.visitMethod(access, name, descriptor, signature, exceptions);
                return new MethodVisitor(Opcodes.ASM9, output) {
                    @Override public void visitMethodInsn(int opcode, String owner, String name, String descriptor, boolean isInterface) {
                        if (opcode == Opcodes.INVOKEVIRTUAL && name.equals("getSystemService") &&
                            descriptor.equals("(Ljava/lang/Class;)Ljava/lang/Object;") && isContext(context, owner)) {
                            super.visitMethodInsn(Opcodes.INVOKESTATIC, BRIDGE, name,
                                "(Landroid/content/Context;Ljava/lang/Class;)Ljava/lang/Object;", false);
                        } else {
                            super.visitMethodInsn(opcode, owner, name, descriptor, isInterface);
                        }
                    }
                };
            }
        };
        return new ClassRemapper(calls, new Remapper() {
            @Override public String map(String name) { return TYPES.getOrDefault(name, name); }
        });
    }

    private static boolean isContext(ClassContext context, String owner) {
        if (owner.equals("android/content/Context")) return true;
        ClassData data = context.loadClassData(owner.replace('/', '.'));
        List<String> parents = data == null ? List.of() : data.getSuperClasses();
        return parents.contains("android.content.Context");
    }
}

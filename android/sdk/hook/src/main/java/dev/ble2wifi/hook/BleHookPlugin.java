package dev.ble2wifi.hook;

import com.android.build.api.instrumentation.FramesComputationMode;
import com.android.build.api.instrumentation.InstrumentationScope;
import com.android.build.api.variant.ApplicationAndroidComponentsExtension;
import java.util.Arrays;
import org.gradle.api.Plugin;
import org.gradle.api.Project;

public final class BleHookPlugin implements Plugin<Project> {
    @Override public void apply(Project project) {
        project.getPluginManager().withPlugin("com.android.application", unused -> {
            var packages = project.getProviders().gradleProperty("ble2wifi.packages").map(value ->
                Arrays.stream(value.split(",")).map(String::trim).filter(prefix -> !prefix.isEmpty())
                    .peek(prefix -> {
                        if (!prefix.matches("[a-zA-Z_$][\\w$]*(\\.[a-zA-Z_$][\\w$]*)+")) {
                            throw new IllegalArgumentException("Invalid BLE2WiFi package: " + prefix);
                        }
                    }).toList()).orElse(java.util.List.of());
            var components = project.getExtensions().getByType(ApplicationAndroidComponentsExtension.class);
            components.onVariants(components.selector().withBuildType("debug"), variant -> {
                if (packages.get().isEmpty()) return;
                var instrumentation = variant.getInstrumentation();
                instrumentation.transformClassesWith(BleVisitor.class, InstrumentationScope.PROJECT, parameters -> {
                    parameters.getPackages().set(packages);
                    return kotlin.Unit.INSTANCE;
                });
                instrumentation.setAsmFramesComputationMode(FramesComputationMode.COPY_FRAMES);
            });
        });
    }
}

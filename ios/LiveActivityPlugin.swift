// LiveActivityPlugin.swift
// Va en la app principal (target "App").
// Conecta la web (index.html) con la Live Activity:
//   window.Capacitor.Plugins.LiveActivity.show({...})  → crea o actualiza la tarjeta
//   window.Capacitor.Plugins.LiveActivity.hide()       → la quita

import Foundation
import Capacitor
import ActivityKit

@objc(LiveActivityPlugin)
public class LiveActivityPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiveActivityPlugin"
    public let jsName = "LiveActivity"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise)
    ]

    @objc func show(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { call.resolve(); return }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            call.reject("Las Live Activities están desactivadas en Ajustes")
            return
        }
        let state = SecretariaAttributes.ContentState(
            title: call.getString("title") ?? "",
            label: call.getString("label") ?? "",
            colorHex: call.getString("colorHex") ?? "#00D2F6",
            start: Date(timeIntervalSince1970: (call.getDouble("startMs") ?? 0) / 1000),
            end: Date(timeIntervalSince1970: (call.getDouble("endMs") ?? 0) / 1000),
            next: call.getString("next") ?? ""
        )
        let content = ActivityContent(state: state, staleDate: state.end.addingTimeInterval(120))

        Task {
            if let current = Activity<SecretariaAttributes>.activities.first {
                await current.update(content)
            } else {
                do {
                    _ = try Activity.request(attributes: SecretariaAttributes(), content: content)
                } catch {
                    call.reject(error.localizedDescription)
                    return
                }
            }
            call.resolve()
        }
    }

    @objc func hide(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { call.resolve(); return }
        Task {
            for activity in Activity<SecretariaAttributes>.activities {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
            call.resolve()
        }
    }
}

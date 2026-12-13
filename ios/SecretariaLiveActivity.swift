// SecretariaLiveActivity.swift
// Va dentro de la extensión de widget (target "SecretariaWidget").
// Dibuja la tarjeta en la pantalla bloqueada y en la Isla Dinámica.
// La cuenta regresiva y la barra avanzan solas, sin internet.

import ActivityKit
import WidgetKit
import SwiftUI

extension Color {
    init(hex: String) {
        var s = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        if s.count == 6 { s += "FF" }
        var v: UInt64 = 0
        Scanner(string: s).scanHexInt64(&v)
        self.init(.sRGB,
                  red: Double((v >> 24) & 0xFF) / 255,
                  green: Double((v >> 16) & 0xFF) / 255,
                  blue: Double((v >> 8) & 0xFF) / 255,
                  opacity: Double(v & 0xFF) / 255)
    }
}

struct SecretariaLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: SecretariaAttributes.self) { context in
            // Pantalla bloqueada
            LockScreenView(state: context.state)
                .activityBackgroundTint(Color.black.opacity(0.55))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            let s = context.state
            let c = Color(hex: s.colorHex)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(s.label, systemImage: "sparkle")
                        .font(.caption.bold())
                        .foregroundColor(c)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(timerInterval: s.start...s.end, countsDown: true)
                        .font(.title3.bold())
                        .monospacedDigit()
                        .foregroundColor(c)
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 90)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(s.title).font(.headline).lineLimit(1)
                        ProgressView(timerInterval: s.start...s.end, countsDown: false) {
                            EmptyView()
                        } currentValueLabel: {
                            EmptyView()
                        }
                        .tint(c)
                        if !s.next.isEmpty {
                            Text(s.next).font(.caption).foregroundColor(.secondary).lineLimit(1)
                        }
                    }
                }
            } compactLeading: {
                Circle().fill(c).frame(width: 12, height: 12)
            } compactTrailing: {
                Text(timerInterval: s.start...s.end, countsDown: true)
                    .monospacedDigit()
                    .font(.caption.bold())
                    .foregroundColor(c)
                    .frame(maxWidth: 52)
            } minimal: {
                Circle().fill(c).frame(width: 12, height: 12)
            }
        }
    }
}

struct LockScreenView: View {
    let state: SecretariaAttributes.ContentState

    var body: some View {
        let c = Color(hex: state.colorHex)
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text(timerInterval: state.start...state.end, countsDown: true)
                    .font(.system(size: 34, weight: .heavy))
                    .monospacedDigit()
                    .foregroundColor(c)
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(state.end, style: .time).font(.headline)
                    Text("termina").font(.caption).foregroundColor(.secondary)
                }
            }
            Text(state.title)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
            ProgressView(timerInterval: state.start...state.end, countsDown: false) {
                EmptyView()
            } currentValueLabel: {
                EmptyView()
            }
            .tint(c)
            if !state.next.isEmpty {
                Text(state.next).font(.caption).foregroundColor(.secondary).lineLimit(1)
            }
        }
        .padding(16)
    }
}

// SecretariaAttributes.swift
// Datos que muestra la Live Activity.
// IMPORTANTE: este archivo debe pertenecer a DOS targets en Xcode:
//   - App (la app principal)
//   - SecretariaWidget (la extensión de widget)
// (Panel derecho de Xcode → "Target Membership" → marca ambos)

import ActivityKit
import Foundation

struct SecretariaAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var title: String      // "Arreglar error en el checkout"
        var label: String      // "Alta", "Reunión", "Colación"
        var colorHex: String   // "#FF9F0A"
        var start: Date        // inicio del bloque
        var end: Date          // fin del bloque
        var next: String       // "Sigue: Reunión con agencia"
    }
}

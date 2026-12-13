// MyViewController.swift
// Va en la app principal (target "App").
// Registra el plugin LiveActivity. En Main.storyboard, cambia la clase
// del "Bridge View Controller" a MyViewController (ver MANUAL, fase 3).

import UIKit
import Capacitor

class MyViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(LiveActivityPlugin())
    }
}

import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// SamuelOS To-do in the bar: the To-do card's one list, in the order he set
// in the app, recurring tasks included. Tick, add, or send a to-do back. All work goes through
// sos.mjs, which runs the app's own models and syncs with os.374585.xyz.
Panel {
  id: root
  moduleName: "samuelevans.todo"
  ipcTarget: "samuelevans.todo"

  readonly property string helper: String(Qt.resolvedUrl("sos.mjs")).replace(/^file:\/\//, "")
  readonly property color fg: bar ? bar.foreground : Commons.Color.foreground
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family

  property var state: ({ signedIn: true, items: [], later: 0 })
  property bool loaded: false
  property string error: ""
  property string loginPayload: ""

  readonly property var items: state.items || []
  readonly property int count: items.length

  // Every helper run (a read or a change) goes through one queue and one
  // process. A tap changes the panel at once (applyLocal) and its helper run
  // queues behind any still in flight, so taps are never dropped and never
  // wait on the network. Only the last queued run's reply is shown: earlier
  // ones predate taps the panel already reflects.
  property var queue: []
  property var current: []

  function run(proc, args) {
    if (proc.running) return false
    proc.command = ["node", helper].concat(args)
    proc.running = true
    return true
  }
  function next() {
    if (jobProc.running || queue.length === 0) return
    current = queue[0]
    queue = queue.slice(1)
    run(jobProc, current)
  }
  function refresh() {
    if (jobProc.running || queue.length > 0) return
    queue = [["todo"]]
    next()
  }
  function act(args) {
    error = ""
    applyLocal(args)
    queue = queue.filter(function(job) { return job.length > 1 }).concat([args])
    next()
  }
  function signIn(password) {
    if (!password) return
    error = ""
    loginPayload = JSON.stringify({ password: password }) + "\n"
    run(loginProc, ["login"])
  }
  // What a change will do, shown before the helper has done it. A new to-do
  // has no id until the helper replies, so it cannot be ticked until then.
  function applyLocal(args) {
    var list = items.slice()
    if (args[0] === "todo-add") {
      var at = list.findIndex(function(i) { return i.kind !== "task" })
      list.splice(at < 0 ? list.length : at, 0, { kind: "task", id: "", title: args[1], note: "", repeats: false })
    } else {
      list = list.filter(function(i) { return i.id !== args[1] })
    }
    state = Object.assign({}, state, { items: list })
  }
  function accept(text) {
    var r
    try { r = JSON.parse(text) } catch (e) { r = { ok: false, error: "Unexpected reply" } }
    if (!r.ok) {
      // A change failed: drop the queued ones and reload the real state.
      error = r.error || "That didn't work"
      if (current.length > 1) queue = [["todo"]]
    } else if (queue.length === 0) {
      state = r
      loaded = true
    }
    next()
  }
  function openApp() { Quickshell.execDetached(["xdg-open", "https://os.374585.xyz"]); close() }

  onOpenedChanged: { if (opened) { error = ""; refresh() } }

  Process { id: jobProc; stdout: StdioCollector { waitForEnd: true; onStreamFinished: root.accept(text) } }
  Process {
    id: loginProc
    stdinEnabled: true
    onStarted: { write(root.loginPayload); root.loginPayload = "" }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var r
        try { r = JSON.parse(text) } catch (e) { r = { ok: false, error: "Unexpected reply" } }
        if (r.ok) root.refresh()
        else root.error = r.error || "Sign-in failed"
      }
    }
  }

  Timer { interval: 30000; repeat: true; running: root.opened; onTriggered: root.refresh() }
  Timer { interval: 300000; repeat: true; running: !root.opened; triggeredOnStart: true; onTriggered: root.refresh() }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: "󰄲"
    opacity: root.count > 0 || root.opened ? 1 : 0.6
    tooltipText: !root.state.signedIn ? "To-do: sign in to SamuelOS"
      : root.count + " to-do" + (root.count === 1 ? "" : "s")
    onPressed: function(b) {
      if (b === Qt.MiddleButton) root.openApp()
      else root.toggle()
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: panel.loadedContent
    contentWidth: panel.fittedContentWidth(Style.space(380))
    contentHeight: panel.fittedContentHeight(panel.loadedContentHeight)

    content: PanelKeyCatcher {
      anchors.fill: parent
      implicitHeight: column.implicitHeight
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }

      Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        spacing: Style.space(10)

        Row {
          width: parent.width
          Column {
            width: parent.width - openButton.width
            spacing: Style.space(2)
            Plain { text: "To-do"; font.pixelSize: Style.font.title; font.bold: true }
            Plain {
              width: parent.width
              text: !root.state.signedIn ? "Signed out"
                : !root.loaded ? "Loading..."
                : root.state.offline ? "Offline. Showing what was last synced."
                : root.count + " to-do" + (root.count === 1 ? "" : "s")
              opacity: 0.7
              font.pixelSize: Style.font.bodySmall
              elide: Text.ElideRight
            }
          }
          Button {
            id: openButton
            iconText: "󰏌"
            tooltipText: "Open SamuelOS"
            foreground: root.fg; fontFamily: root.fontFamily; bordered: true
            onClicked: root.openApp()
          }
        }

        Plain {
          width: parent.width
          visible: root.error !== ""
          text: root.error
          color: Commons.Color.urgent
          font.pixelSize: Style.font.bodySmall
          wrapMode: Text.Wrap
        }

        // Signed out: one password box. The password goes to sos.mjs on
        // stdin and only the session cookie is kept.
        Column {
          width: parent.width
          spacing: Style.space(8)
          visible: !root.state.signedIn
          Plain { width: parent.width; text: "Sign in to SamuelOS to see your to-dos."; font.pixelSize: Style.font.bodySmall; wrapMode: Text.Wrap }
          TextField {
            id: passwordField
            width: parent.width
            focus: !root.state.signedIn
            password: true
            placeholderText: "SamuelOS password"
            foreground: root.fg
            Keys.onReturnPressed: { root.signIn(text); text = "" }
            Keys.onEnterPressed: { root.signIn(text); text = "" }
            Keys.onEscapePressed: root.close()
          }
          Button {
            text: loginProc.running ? "Signing in..." : "Sign in"
            foreground: root.fg; fontFamily: root.fontFamily; bordered: true; active: true
            onClicked: { root.signIn(passwordField.text); passwordField.text = "" }
          }
          Connections { target: root; function onOpenedChanged() { passwordField.text = "" } }
        }

        TextField {
          id: addField
          width: parent.width
          visible: root.state.signedIn
          focus: root.state.signedIn
          placeholderText: "Add a to-do"
          foreground: root.fg
          Keys.onReturnPressed: { if (text.trim() !== "") { root.act(["todo-add", text.trim()]); text = "" } }
          Keys.onEnterPressed: { if (text.trim() !== "") { root.act(["todo-add", text.trim()]); text = "" } }
          Keys.onEscapePressed: root.close()
        }

        Plain {
          visible: root.state.signedIn && root.loaded && root.items.length === 0
          text: "Nothing on the list. Move a task over in SamuelOS, or add one above."
          width: parent.width
          wrapMode: Text.Wrap
          opacity: 0.6
          font.pixelSize: Style.font.bodySmall
        }

        Column {
          width: parent.width
          spacing: Style.space(2)
          visible: root.state.signedIn
          Repeater {
            model: root.items
            delegate: ItemRow {
              required property var modelData
              title: modelData.title
              when: modelData.kind === "task" ? "" : modelData.note
              trailing: modelData.kind === "task" ? modelData.note : (modelData.repeats ? "󰑖" : "")
              backVisible: modelData.kind === "task"
              onTicked: if (modelData.id) root.act([modelData.kind === "task" ? "todo-done" : "recurring-done", modelData.id])
              onSentBack: if (modelData.id) root.act(["todo-back", modelData.id])
            }
          }
        }

        Plain {
          visible: root.state.signedIn && (root.state.later || 0) > 0
          text: root.state.later + " recurring not due yet. Open SamuelOS to edit them."
          opacity: 0.55
          font.pixelSize: Style.font.caption
        }
      }
    }
  }

  // One row: a tick box, an optional time, the title, an optional trailing
  // note and, for to-do items, a Back button.
  component ItemRow: Rectangle {
    id: row
    property string title: ""
    property string when: ""
    property string trailing: ""
    property bool backVisible: false
    property bool busy: false
    signal ticked()
    signal sentBack()

    width: parent ? parent.width : 0
    height: Math.max(titleText.implicitHeight, Style.space(22)) + Style.space(10)
    radius: Style.spacing.labelGap
    color: hover.hovered ? Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.08) : "transparent"

    HoverHandler { id: hover }

    Plain {
      id: box
      anchors.left: parent.left
      anchors.leftMargin: Style.space(6)
      anchors.verticalCenter: parent.verticalCenter
      text: row.busy ? "󰄲" : "󰄱"
      font.pixelSize: Style.font.body
      MouseArea {
        anchors.fill: parent
        anchors.margins: -Style.space(4)
        cursorShape: Qt.PointingHandCursor
        enabled: !row.busy
        onClicked: { row.busy = true; row.ticked() }
      }
    }
    Plain {
      id: whenText
      anchors.left: box.right
      anchors.leftMargin: Style.space(8)
      anchors.verticalCenter: parent.verticalCenter
      visible: row.when !== ""
      text: row.when
      opacity: 0.55
      font.pixelSize: Style.font.caption
    }
    Plain {
      id: titleText
      anchors.left: whenText.visible ? whenText.right : box.right
      anchors.leftMargin: Style.space(8)
      anchors.right: trail.left
      anchors.rightMargin: Style.space(8)
      anchors.verticalCenter: parent.verticalCenter
      text: row.title
      opacity: row.busy ? 0.5 : 1
      font.pixelSize: Style.font.bodySmall
      elide: Text.ElideRight
    }
    Row {
      id: trail
      anchors.right: parent.right
      anchors.rightMargin: Style.space(6)
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(6)
      Plain {
        anchors.verticalCenter: parent.verticalCenter
        visible: row.trailing !== ""
        text: row.trailing
        opacity: 0.5
        font.pixelSize: Style.font.caption
      }
      Button {
        visible: row.backVisible
        text: "Back"
        tooltipText: "Send back to Tasks"
        foreground: root.fg; fontFamily: root.fontFamily; bordered: true
        fontSize: Style.font.caption
        onClicked: { row.busy = true; row.sentBack() }
      }
    }
  }

  component Plain: Text {
    textFormat: Text.PlainText
    color: root.fg
    font.family: root.fontFamily
  }
}

"""Fail-closed smoke tests for analyze.py. Run: python3 -m unittest benchmarks/si-rb/study/test_analyze.py"""
import json, pathlib, subprocess, sys, tempfile, unittest
SCRIPT=pathlib.Path(__file__).with_name("analyze.py")
class FailClosedTests(unittest.TestCase):
    def test_missing_gates_never_award_tier(self):
        with tempfile.TemporaryDirectory() as td:
            p=pathlib.Path(td)
            (p/"data.csv").write_text("task_id,domain,arm,participant_id,score,valid,critical_failure\nt1,reasoning,human,h1,1,1,0\nt1,reasoning,system,s1,1,1,0\n",encoding="utf-8")
            (p/"prereg.json").write_text(json.dumps({"status":"DRAFT"}),encoding="utf-8")
            (p/"gates.json").write_text("{}",encoding="utf-8")
            run=subprocess.run([sys.executable,str(SCRIPT),"--data",str(p/"data.csv"),"--prereg",str(p/"prereg.json"),"--gates",str(p/"gates.json"),"--out",str(p/"out.json")],capture_output=True,text=True)
            self.assertNotEqual(run.returncode,0)
            self.assertIn("ANALYSIS_BLOCKED",run.stderr)
            self.assertFalse((p/"out.json").exists())
    def test_invalid_scores_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            p=pathlib.Path(td)
            (p/"data.csv").write_text("task_id,domain,arm,participant_id,score,valid,critical_failure\nt1,reasoning,human,h1,1.5,1,0\n",encoding="utf-8")
            (p/"prereg.json").write_text("{}",encoding="utf-8")
            (p/"gates.json").write_text("{}",encoding="utf-8")
            run=subprocess.run([sys.executable,str(SCRIPT),"--data",str(p/"data.csv"),"--prereg",str(p/"prereg.json"),"--gates",str(p/"gates.json"),"--out",str(p/"out.json")],capture_output=True,text=True)
            self.assertNotEqual(run.returncode,0)
            self.assertIn("invalid score/flags",run.stderr)
if __name__=="__main__": unittest.main()

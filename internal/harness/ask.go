package harness

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
)

// askTool hands the author questions. The call returns at once, because Agents give a tool call little time:
// the turn waits for the answers after the Agent stops, and goes on with them in the same session.
const askTool = "ask_author"

const askedText = "问题已经交给作者。页面会显示问题和选项，不用在回复里再说一遍。现在就停下来结束这次输出，不要继续修改，也不要替作者回答；作者的回答会作为下一条消息发给你，那时再接着做。"

func askQuestions(t *execution, _ context.Context, args json.RawMessage) ([]map[string]any, error) {
	in, err := decode[wire.Question](args)
	if err != nil {
		return nil, err
	}
	if len(in.Questions) == 0 {
		return nil, errors.New("questions 里至少要有一个问题。")
	}
	t.outputMu.Lock()
	defer t.outputMu.Unlock()
	if t.question != nil {
		in.Questions = append(t.question.Questions, in.Questions...)
	}
	t.question = &in
	return []map[string]any{textContent(askedText)}, nil
}

// takeQuestion returns what the Agent asked during the prompt that just ended, or nil.
func (t *execution) takeQuestion() *wire.Question {
	t.outputMu.Lock()
	defer t.outputMu.Unlock()
	q := t.question
	t.question = nil
	return q
}

// askQuestion waits for the author's answers and words them for the Agent.
func (t *execution) askQuestion(ctx context.Context, q *wire.Question) (string, error) {
	q.RequestID = rand.Text()
	a, err := t.await(ctx, "question.request", q.RequestID, wire.Report{TaskID: t.task.ID, Question: q})
	if err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString("作者的回答：\n")
	for i, item := range q.Questions {
		answer := a.Answers[i]
		if answer == "" {
			answer = "（没有选，由你决定）"
		}
		fmt.Fprintf(&b, "%d. %s\n%s\n", i+1, item.Question, answer)
	}
	b.WriteString("按这些回答继续完成作者原来的需求。")
	return b.String(), nil
}
